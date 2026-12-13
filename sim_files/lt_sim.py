#!/usr/bin/env python3
"""
Headless simulator for the Laplace Transforms custom theory (theory.js).

Why this exists: the sim-3.0 web simulator in this folder has LT-main and
LT-c1..c4 as separate TypeScript reimplementations, which drift from
theory.js and cannot be run from the command line. This simulator mirrors
the formulas in theory.js (main system + Assignments 1-5, including the
repeatable Convolution assignment) in log10 space, so balance questions
like "how long to e10000?" can be answered by running it:

    python3 lt_sim.py assignment 5                 # first Convolution run
    python3 lt_sim.py assignment 5 --completions 9 # tenth run (alpha -0.9)
    python3 lt_sim.py assignment 1                 # Trigonometry, etc.
    python3 lt_sim.py main --from-rho 2100         # one publication run
    python3 lt_sim.py progression --target 3500    # chain pubs + assignments
    python3 lt_sim.py progression --target 10000 --a5-spacing 250

Conventions: currencies, rates and costs are log10 values ("dex").
A balance of -inf means zero. Time is in seconds, with the game's 1.5x
tick multiplier folded in (dt is game-time, elapsed real time is dt/1.5,
matching sim-3.0). Buying assumes the autobuyer: every affordable upgrade
in the active domain is bought, subject to per-system buying conditions
that encode obvious strategy (e.g. not buying c2s to an odd level in
Assignment 1, where it would make I negative).

This is a balance model, not a bit-exact replay: permanent upgrade costs
(Laplace unlock, buy-all, autobuyer), milestone refund rules and UI
timing are approximated. Formulas, costs and rewards follow theory.js.
"""

import argparse
import math
import os
import sys
from functools import lru_cache

NEG = float("-inf")


def ladd(a, b):
    """log10(10^a + 10^b), a/b are dex values."""
    if a == NEG:
        return b
    if b == NEG:
        return a
    if a < b:
        a, b = b, a
    return a + math.log10(1 + 10 ** (b - a))


def lsub(a, b):
    """log10(10^a - 10^b) for a > b, else -inf."""
    if a <= b:
        return NEG
    return a + math.log10(1 - 10 ** (b - a))


def l10(x):
    # Accepts numbers and strings like "1e1400" (beyond float range).
    if isinstance(x, str):
        mantissa, _, exponent = x.partition("e")
        return math.log10(float(mantissa)) + int(exponent)
    return math.log10(x) if x > 0 else NEG


def stepwise(level, offset=0):
    """Utils.getStepwisePowerSum(level, 2, 10, offset), returned as dex.
    Closed form: with n = level+offset = 10b + r, the sum is
    10(2^b - 1) + r*2^b = 2^b(10 + r) - 10."""
    n = level + offset
    if n <= 0:
        return NEG
    b, r = divmod(n, 10)
    return b * l10(2) + l10(10 + r - 10 / 2 ** b) if b < 60 else \
        b * l10(2) + l10(10 + r)


# ---------------------------------------------------------------- costs

class ExpCost:
    def __init__(self, base, inc, first_free=False):
        self.base, self.inc, self.first_free = base, inc, first_free
        self.base_dex, self.inc_dex = l10(base), l10(inc)

    def cost(self, level):
        if self.first_free:
            if level == 0:
                return NEG
            level -= 1
        return self.base_dex + level * self.inc_dex

    def cumulative_cost(self, level, count):
        # log10 of sum of the next `count` level costs from `level`.
        if count <= 0:
            return NEG
        if self.first_free and level == 0:
            if count == 1:
                return NEG
            return self.cumulative_cost(1, count - 1)
        first = self.cost(level)
        if self.inc == 1:
            return first + l10(count)
        if count * self.inc_dex < 250:
            return first + l10((self.inc ** count - 1) / (self.inc - 1))
        return (first + (count - 1) * self.inc_dex
                + l10(self.inc / (self.inc - 1)))


class SuperExpCost:
    """theory.js SuperExponentialCost(initial, firstIncrease, increment)."""

    def __init__(self, initial, first_increase, increment):
        self.initial = l10(initial)
        self.first = l10(first_increase)
        self.inc = l10(increment)

    def cost(self, level):
        return self.initial + level / 2 * (2 * self.first + (level - 1) * self.inc)


class CompositeCost:
    def __init__(self, cutoff, cost1, cost2):
        self.cutoff, self.cost1, self.cost2 = cutoff, cost1, cost2

    def cost(self, level):
        if level < self.cutoff:
            return self.cost1.cost(level)
        return self.cost2.cost(level - self.cutoff)


# ---------------------------------------------------------------- variables

class Var:
    """An upgrade: cost model, currency (0=rho, 1=Lambda), domain it can be
    bought in (False=t-domain, True=s-domain), max level, and a value
    function level -> dex (log10 of the variable's value)."""

    def __init__(self, name, cost, currency, laplace, value, max_level=None):
        self.name = name
        self.cost_model = cost
        self.currency = currency
        self.laplace = laplace
        self.value_fn = value
        self.max_level = max_level
        self.level = 0

    @property
    def cost(self):
        return self.cost_model.cost(self.level)

    @property
    def value(self):
        return self.value_fn(self.level)


def v_step(offset=0):
    return lambda level: stepwise(level, offset)


def v_base(base):
    return lambda level: level * l10(base)


def v_const(x):
    return lambda level: l10(x)


# ---------------------------------------------------------------- engine

class System:
    """Base tick/buy engine. Subclasses define variables and rates.

    rates() returns (rho_rate_dex, lambda_rate_dex) for the active domain;
    the inactive domain's rate is ignored. Signed rates (Assignments 1-2)
    are handled by returning (dex, sign) tuples via signed_rates().
    """

    name = "system"
    goal_dex = None

    def __init__(self, cycle=(60.0, 60.0)):
        self.cycle = cycle  # (seconds in t-domain, seconds in s-domain)
        self.bal = [NEG, NEG]
        self.max_rho = NEG
        self.max_lambda = NEG
        self.laplace = False
        self.timer = 0.0
        self.time = 0.0
        self.dt = 1.0
        self.max_dt = 3600.0
        self.transforms = 0
        self.variables = self.make_variables()
        self.by_name = {v.name: v for v in self.variables}

    def make_variables(self):
        raise NotImplementedError

    def signed_rates(self):
        raise NotImplementedError

    def buy_condition(self, var):
        return True

    def on_transform(self):
        pass

    def should_transform(self):
        return False

    def buy_all(self):
        # Buy each affordable upgrade in the active domain. Bulk-buy per
        # variable (levels can reach thousands in the main system), with
        # a second pass for conditions that depend on other levels.
        for _ in range(2):
            bought_any = False
            for var in reversed(self.variables):
                if var.laplace != self.laplace:
                    continue
                while (var.max_level is None or var.level < var.max_level) \
                        and self.buy_condition(var) \
                        and self.bal[var.currency] >= var.cost:
                    count = 1
                    if isinstance(var.cost_model, ExpCost) and \
                            self.bal[var.currency] - var.cost > 2:
                        # Binary-search the bulk count affordable now.
                        lo, hi = 1, 2
                        cap = (var.max_level - var.level
                               if var.max_level is not None else 100000)
                        while hi <= cap and self.bal[var.currency] >= \
                                var.cost_model.cumulative_cost(var.level, hi):
                            lo, hi = hi, hi * 2
                        hi = min(hi, cap + 1)
                        while lo + 1 < hi:
                            mid = (lo + hi) // 2
                            if self.bal[var.currency] >= \
                                    var.cost_model.cumulative_cost(
                                        var.level, mid):
                                lo = mid
                            else:
                                hi = mid
                        count = lo
                    total = var.cost_model.cumulative_cost(var.level, count) \
                        if isinstance(var.cost_model, ExpCost) else var.cost
                    self.bal[var.currency] = lsub(
                        self.bal[var.currency], total)
                    var.level += count
                    bought_any = True
            if not bought_any:
                break

    def tick(self):
        cap = self.cycle[1] if self.laplace else self.cycle[0]
        if self.timer >= cap - 1.0 or self.should_transform():
            self.timer = 0.0
            self.laplace = not self.laplace
            self.transforms += 1
            self.on_transform()
        # Event-driven dt: jump to the next affordable upgrade or the
        # cycle boundary, whichever comes first (capped by max_dt for
        # systems where t itself moves, e.g. Assignments 2-4).
        dt = min(self.max_dt, cap - self.timer) if cap > self.timer else self.max_dt
        rates = self.signed_rates()
        idx = 1 if self.laplace else 0
        rate_dex, sign = rates[idx]
        if rate_dex != NEG and sign > 0:
            bal = self.bal[idx]
            costs = [var.cost for var in self.variables
                     if var.laplace == self.laplace
                     and var.currency == idx
                     and (var.max_level is None or var.level < var.max_level)
                     and self.buy_condition(var)]
            if costs:
                cheapest = min(costs)
                if bal == NEG:
                    dt_event = 10 ** max(-3.0, min(7.0, cheapest - rate_dex))
                elif bal < cheapest:
                    dt_event = 10 ** max(-3.0, min(7.0, lsub(cheapest, bal) - rate_dex))
                else:
                    dt_event = 0.1
                dt = min(dt, max(dt_event * 1.01, 0.1))
            gain = rate_dex + l10(dt)
            if sign > 0:
                self.bal[idx] = ladd(self.bal[idx], gain)
            else:
                self.bal[idx] = lsub(self.bal[idx], gain) if self.bal[idx] > gain else NEG
        self.after_tick(dt)
        self.timer += dt / 1.5
        self.time += dt / 1.5
        self.dt = min(self.dt * 1.02, self.max_dt)
        self.max_rho = max(self.max_rho, self.bal[0])
        self.max_lambda = max(self.max_lambda, self.bal[1])
        self.buy_all()

    def after_tick(self, dt):
        pass

    def run_until(self, condition, max_time=1e9):
        while not condition(self) and self.time < max_time:
            self.tick()
        return self

    def levels(self):
        return {v.name: v.level for v in self.variables}


PI_EXP = float(os.environ.get("LT_PI_EXP", "3"))
PI_OFFSET = float(os.environ.get("LT_PI_OFFSET", "0"))
PI_MID_EXP = float(os.environ.get("LT_PI_MID_EXP", "2.21"))
PI_CAP_DEX = float(os.environ.get("LT_PI_CAP",
                                  str(PI_OFFSET + PI_EXP * 100 + PI_MID_EXP * 200)))


def tau_dex(rho_dex):
    """log10(tau) for log10(rho): e2000 rho -> e100 tau,
    e8000 rho -> e500 tau, e10000 rho -> e600 tau."""
    if rho_dex <= 2000:
        return 0.05 * rho_dex
    if rho_dex <= 8000:
        return 100 + (rho_dex - 2000) / 15
    return 500 + 0.05 * (rho_dex - 8000)


# ---------------------------------------------------------------- main system

# Milestone route from sim-3.0 LT-main: [c1Exp, piExp, lambdaBase] by stage.
MILESTONE_ROUTE = [
    [0, 0, 0], [0, 0, 1], [0, 0, 2], [1, 0, 2], [2, 0, 2], [3, 0, 2],
    [3, 1, 2], [3, 2, 2], [3, 3, 2], [3, 4, 2],
]
MILESTONE_POINTS = [0, 20, 40, 60, 80, 100, 120, 140, 160, 180]


class MainSystem(System):
    name = "main"

    def __init__(self, last_pub_dex=0.0, assignments_cleared=0,
                 convolution_alpha=0.0, cycle=(3600.0, 120.0)):
        self.last_pub = last_pub_dex
        self.assignments = assignments_cleared
        self.alpha = convolution_alpha
        # Piecewise tau: log10(tau) = 0.05*dex to e2000 (tau e100),
        # then 1/15 per dex to e8000 (tau e500), then 0.05 per dex
        # to e10000 (tau e600). Pi = tau^3 / 2 reproduces the old
        # rho^0.15 Pi scale in the first segment; hard-capped at
        # PI_CAP_DEX so publications stop helping past the cap.
        td = tau_dex(last_pub_dex)
        pi_raw = (PI_OFFSET + PI_EXP * td if td <= 100
                  else PI_OFFSET + PI_EXP * 100 + PI_MID_EXP * (td - 100))
        self.pi_dex = max(0.0, min(PI_CAP_DEX, pi_raw - l10(2)))
        self.t_dex = NEG          # log10(t)
        self.s_dex = l10((1 + 5 ** 0.5) / 2 - 1)  # log10(s), starts phi-1
        self.max_t_dex = NEG
        super().__init__(cycle=cycle)
        self.update_milestones()

    def make_variables(self):
        lam_base = lambda: 6 * 10 ** self.milestones[2] + (
            100 * self.assignments if self.assignments > 0 else 0)
        self._lam_base = lam_base
        return [
            Var("c1", ExpCost(10, 1.8), 0, False, v_step(1)),
            Var("c2", ExpCost(750, 9), 0, False, v_base(2)),
            Var("c3", ExpCost(100, 15), 0, False, v_base(2)),
            Var("tdot", ExpCost(400, 15, first_free=True), 0, False,
                v_step(0), max_level=600),
            Var("c1s", ExpCost(1e4, 24), 1, True,
                lambda level: level * 0.5 * l10(math.e)),
            Var("c2s", ExpCost(1e5, 3, first_free=True), 1, True, v_step(0)),
            Var("lambda", CompositeCost(36, ExpCost(1e5, 1e5),
                                        SuperExpCost(1e185, 1e5, 30)),
                1, True, lambda level: level * l10(lam_base())),
            Var("lambda_exp", SuperExpCost(1e25, 1e10, 1e4), 1, True,
                v_const(1)),
            Var("tdot_exp", ExpCost("1e900", 1e5), 0, False, v_const(1)),
            Var("omega_t", ExpCost("1e1400", 16), 0, False, v_base(2 ** 0.1)),
            Var("omega_s", ExpCost("1e210", 1e4), 1, True, v_base(2)),
        ]

    def update_milestones(self):
        dex = max(self.last_pub, self.max_rho if self.max_rho != NEG else 0)
        stage = sum(1 for p in MILESTONE_POINTS if dex >= p) - 1
        self.milestones = MILESTONE_ROUTE[min(stage, len(MILESTONE_ROUTE) - 1)]

    def buy_condition(self, var):
        # tdot_exp unlocks after Assignment 2, omega after Assignment 3.
        if var.name == "tdot_exp":
            return self.assignments >= 2
        if var.name in ("omega_t", "omega_s"):
            return self.assignments >= 3
        if var.name == "tdot":
            return var.level < 600
        return True

    def pi_exponent(self):
        return (0.1 + 0.1 * self.milestones[1]
                - float(os.environ.get('LT_ALPHA_COEFF', '0.3')) * self.alpha)

    def signed_rates(self):
        v = self.by_name
        omega = v["omega_t"].value + v["omega_s"].value
        if self.laplace:
            # Lambda_dot = Pi^exp * Omega * c1s * c2s^2 * s(s+1)
            qs = (v["c1s"].value + 2 * v["c2s"].value + self.s_dex
                  + ladd(self.s_dex, 0))
            rate = self.pi_dex * self.pi_exponent() + omega + qs
            return [(NEG, 0), (rate, 1)]
        # rho_dot = Pi * Omega^exp * lambda^(1+0.05*lambda_exp)
        #           * c1^(1+0.05*c1_milestone) * c2 * q, q = c3(1-e^-t)
        omega_exp = 1.0
        if self.assignments >= 4 and self.t_dex != NEG:
            omega_exp = 1 + max(0.0, self.t_dex) / 450
        q = v["c3"].value
        if self.t_dex < 2:
            t = 10 ** self.t_dex if self.t_dex != NEG else 0.0
            q += l10(1 - math.exp(-t)) if t > 0 else NEG
        rate = (self.pi_dex + omega_exp * omega
                + v["lambda"].value * (1 + 0.05 * v["lambda_exp"].level)
                + v["c1"].value * (1 + 0.05 * self.milestones[0])
                + v["c2"].value + q)
        return [(rate, 1), (NEG, 0)]

    def after_tick(self, dt):
        v = self.by_name
        if self.laplace:
            # t decays e^-dt, the lost t transfers into s. With dt in
            # game-time this is effectively instant for dt > ~5.
            if self.t_dex != NEG:
                frac = 1 - math.exp(-dt)
                if frac > 0:
                    self.s_dex = ladd(self.s_dex, self.t_dex + l10(frac))
                self.t_dex = self.t_dex - dt * l10(math.e) if dt < 700 else NEG
                if self.t_dex < -30:
                    self.t_dex = NEG
        else:
            tdot_dex = (l10(0.05)
                        + v["tdot"].value * (1 + 0.01 * v["tdot_exp"].level))
            self.t_dex = ladd(self.t_dex, tdot_dex + l10(dt))
            self.max_t_dex = max(self.max_t_dex, self.t_dex)
        self.update_milestones()

    def run_publication(self, target_dex=None, max_time=1e9):
        """Simulate one publication; publish at peak tau/hour (sim-3.0
        logic) or when target_dex is reached."""
        pub_t, pub_rho, max_tau_h = 0.0, NEG, -1.0
        while self.time < max_time:
            self.tick()
            if target_dex is not None and self.max_rho >= target_dex:
                pub_t, pub_rho = self.time, self.max_rho
                break
            if self.time > 0 and self.max_rho != NEG:
                tau_h = (self.max_rho - self.last_pub) / (self.time / 3600)
                if tau_h > max_tau_h or pub_rho < self.last_pub or pub_rho < 7:
                    max_tau_h, pub_t, pub_rho = tau_h, self.time, self.max_rho
            if (not self.laplace and self.transforms > 0
                    and self.time > 2 * pub_t and pub_rho > 7):
                break
        return {
            "time": pub_t, "rho_dex": pub_rho, "max_rho_dex": self.max_rho,
            "max_lambda_dex": self.max_lambda, "max_t_dex": self.max_t_dex,
            "levels": self.levels(), "milestones": list(self.milestones),
            "pi_exponent": self.pi_exponent(),
        }


# ---------------------------------------------------------------- assignments

class Assignment1(System):
    """Trigonometry. t slider parked at 0.5 or 1.5 by lambda sign parity,
    so sin(pi t) = +/-1 matching lambda = (-3)^level, and the code's
    q_s = 1/(1+s) with s = e^(2 pi i t) = -1 gives Re/Im corrections 0:
    R_dot = c1s, I_dot = c2s / 1.1."""

    name = "assignment1-trigonometry"
    goal_dex = 20

    def __init__(self, cycle=(60.0, 300.0)):
        self.r_dex = NEG
        self.i_dex = NEG
        super().__init__(cycle=cycle)

    def make_variables(self):
        return [
            Var("c1", ExpCost(10, 1.8), 0, False, v_step(1)),
            Var("c2", ExpCost(750, 9), 0, False, v_base(2)),
            Var("c3", ExpCost(10000, 22), 0, False, v_base(1.618033988749894)),
            Var("c1s", ExpCost(2000, 10), 1, True, v_base(2)),
            Var("c2s", ExpCost(500, 4), 1, True, v_base(1.5)),
            Var("lambda", ExpCost(10, 10), 1, True, v_base(3)),
        ]

    def buy_condition(self, var):
        # c2s = (-1.5)^level: odd level makes I (and Lambda growth)
        # negative, so only buy it in pairs.
        if var.name == "c2s" and var.level % 2 == 0:
            return self.bal[1] >= ladd(var.cost, ExpCost(500, 4).cost(var.level + 1))
        return True

    def signed_rates(self):
        v = self.by_name
        if self.laplace:
            if self.r_dex == NEG or self.i_dex == NEG:
                return [(NEG, 0), (NEG, 0)]
            rate = v["c3"].value + self.r_dex + self.i_dex
            return [(NEG, 0), (rate, 1)]
        rate = v["c1"].value + v["c2"].value + v["lambda"].value
        return [(rate, 1), (NEG, 0)]

    def after_tick(self, dt):
        if self.laplace:
            v = self.by_name
            self.r_dex = ladd(self.r_dex, v["c1s"].value + l10(dt))
            sign = 1 if v["c2s"].level % 2 == 0 else -1
            gain = v["c2s"].value - l10(1.1) + l10(dt)
            if sign > 0:
                self.i_dex = ladd(self.i_dex, gain)
            elif self.i_dex > gain:
                self.i_dex = lsub(self.i_dex, gain)
            else:
                self.i_dex = NEG


class Assignment2(System):
    """Time Conundrum. q_t = t^n e^(lambda t), n odd, lambda = 0.7^level.
    Strategy: farm Lambda, buy the time machine, reverse t to -100 in the
    s-domain, then harvest rho while q_t is hugely negative."""

    name = "assignment2-time-conundrum"
    goal_dex = 25

    def __init__(self, cycle=(120.0, 300.0)):
        self.t_var = 5.0
        super().__init__(cycle=cycle)
        self.laplace = True
        self.max_dt = 5.0

    def should_transform(self):
        if self.laplace:
            return (self.by_name["time_machine"].level > 0
                    and self.t_var <= -100.0)
        return self.t_var >= 0.0

    def make_variables(self):
        return [
            Var("c1", ExpCost(10, 1.8, first_free=True), 0, False, v_step(0)),
            Var("c2", ExpCost(100, 12), 0, False, v_base(2)),
            Var("n", ExpCost(1000, 500), 0, False, v_const(1), max_level=4),
            Var("c1s", ExpCost(50, 1.8, first_free=True), 1, True, v_step(0)),
            Var("c2s", ExpCost(11, 11, first_free=True), 1, True, v_base(2)),
            Var("lambda", ExpCost(100, 1000), 1, True, v_const(1), max_level=10),
            Var("time_machine", ExpCost(1e7, 2), 1, True, v_const(1), max_level=1),
        ]

    def n_value(self):
        return 2 * self.by_name["n"].level + 1

    def lambda_value(self):
        return 0.7 ** self.by_name["lambda"].level

    def signed_rates(self):
        v = self.by_name
        if self.laplace:
            # q_s = n! / lambda^(n+1)  (s = 2 lambda)
            n = self.n_value()
            qs = l10(math.factorial(n)) - (n + 1) * l10(self.lambda_value())
            rate = v["c1s"].value + v["c2s"].value + qs
            return [(NEG, 0), (rate, 1)]
        # rho_dot = c1 c2 (1 - q_t)
        n, lam, t = self.n_value(), self.lambda_value(), self.t_var
        if t == 0:
            q_dex, q_sign = NEG, 0
        else:
            q_dex = n * l10(abs(t)) + lam * t * l10(math.e)
            q_sign = 1 if t > 0 else -1  # n is odd
        base = v["c1"].value + v["c2"].value
        if q_sign <= 0:
            # 1 - q = 1 + |q|
            return [(base + ladd(0, q_dex), 1), (NEG, 0)]
        if q_dex < 0:
            return [(base + l10(1 - 10 ** q_dex), 1), (NEG, 0)]
        return [(base + q_dex, -1), (NEG, 0)]

    def after_tick(self, dt):
        if self.laplace:
            if self.by_name["time_machine"].level > 0:
                self.t_var = max(-100.0, self.t_var - dt)
        else:
            self.t_var = min(3600.0, self.t_var + dt)


class Assignment3(System):
    """Differential Equations. q_dot = (c - lambda)^2, lambda = c1s/c2s
    (linear levels), c = e^(level+1); rho_dot = omega_t omega_s pi^-q
    (the displayed c factor is not in the tick code); s = 1/t,
    q_s = (c-lambda)^2 t^2. Strategy mirrors sim-3.0 LT-c4: farm Lambda
    at large t, reset t/q and c1s/c2s on transform."""

    name = "assignment3-differential-equations"
    goal_dex = 20

    def __init__(self, cycle=(55.0, 300.0)):
        self.t_var = 0.0
        self.q_dex = NEG
        super().__init__(cycle=cycle)
        self.max_dt = 10.0

    def make_variables(self):
        return [
            Var("omega_t", ExpCost(10, 10), 0, False, v_base(6)),
            Var("omega_s", ExpCost(10, 10), 1, True, v_base(7 ** 0.1)),
            Var("c", ExpCost(1e5, 1e4), 0, False, v_const(1)),
            Var("c1s", ExpCost(1000, 1.2), 1, True, v_const(1)),
            Var("c2s", ExpCost(1e6, 1.5), 1, True, v_const(1)),
        ]

    def factor(self):
        c = math.e ** (self.by_name["c"].level + 1)
        lam = (self.by_name["c1s"].level + 1) / (self.by_name["c2s"].level + 1)
        return (c - lam) ** 2

    def buy_condition(self, var):
        # c1s/c2s only bought to tune lambda towards c; the sim-3.0
        # strategy never buys them (lambda = 1, factor = (e-1)^2 at c=0).
        return var.name not in ("c1s", "c2s")

    def on_transform(self):
        if self.laplace:
            pass
        else:
            self.t_var = 0.0
            self.q_dex = NEG

    def signed_rates(self):
        v = self.by_name
        omega = v["omega_t"].value + v["omega_s"].value
        if self.laplace:
            if self.t_var <= 0:
                return [(NEG, 0), (NEG, 0)]
            qs = l10(self.factor()) + 2 * l10(self.t_var)
            return [(NEG, 0), (omega + qs, 1)]
        decay = -l10(math.pi) * (10 ** self.q_dex if self.q_dex != NEG else 0)
        return [(omega + decay, 1), (NEG, 0)]

    def after_tick(self, dt):
        if not self.laplace:
            self.t_var += dt
            self.q_dex = ladd(self.q_dex, l10(self.factor()) + l10(dt))


class Assignment4(System):
    """Unit Step Functions. t counts down from 30 to lambda = 25*0.9^level;
    rho production only while t > lambda. s = 1/t,
    q_s = c3s * t * e^(-lambda/t). t resets are limited (4), so the
    strategy farms Lambda first and preserves the t window."""

    name = "assignment4-unit-step"
    goal_dex = 30

    def __init__(self, cycle=(55.0, 300.0)):
        self.t_var = 30.0
        self.resets_left = 4
        self.window_spent = False
        super().__init__(cycle=cycle)
        self.laplace = True  # farm Lambda before spending the t window
        self.max_dt = 5.0

    def rho_rate_dex(self):
        v = self.by_name
        return (v["c1"].value + v["c2"].value
                + v["c3s"].value + v["c3"].value)

    def should_transform(self):
        if self.laplace:
            # Spend the t window once the rho rate can plausibly reach
            # the goal inside the remaining windows, or Lambda stalls.
            windows = max(1, self.resets_left + 1)
            window_seconds = max(1.0, 30.0 - self.lambda_value())
            if self.window_spent:
                return False
            return self.rho_rate_dex() + l10(windows * window_seconds) >= self.goal_dex
        if self.t_var <= self.lambda_value() and self.resets_left == 0:
            self.window_spent = True
            return True
        return False

    def make_variables(self):
        return [
            Var("c1", SuperExpCost(30, 8, 1.25), 0, False, v_base(2)),
            Var("c2", SuperExpCost(100, 12, 1.25), 0, False, v_base(3)),
            Var("c3", ExpCost(50, 1.8), 0, False, v_base(2 ** 0.1)),
            Var("c1s", ExpCost(50, 1.8), 1, True, v_base(2 ** 0.1)),
            Var("c2s", ExpCost(11, 3, first_free=True), 1, True, v_base(3 ** 0.1)),
            Var("c3s", ExpCost(100, 6.25), 1, True, v_base(2)),
            Var("lambda", ExpCost(100, 40), 1, True, v_const(1)),
        ]

    def lambda_value(self):
        return 25 * 0.9 ** self.by_name["lambda"].level

    def signed_rates(self):
        v = self.by_name
        if self.laplace:
            qs = (v["c3s"].value + l10(self.t_var)
                  - self.lambda_value() / self.t_var * l10(math.e))
            rate = (v["c1"].value + v["c2"].value + v["c1s"].value
                    + v["c2s"].value + qs)
            return [(NEG, 0), (rate, 1)]
        if self.t_var <= self.lambda_value():
            return [(NEG, 0), (NEG, 0)]
        q = v["c3s"].value + v["c3"].value
        return [(v["c1"].value + v["c2"].value + q, 1), (NEG, 0)]

    def after_tick(self, dt):
        if not self.laplace:
            self.t_var = max(self.lambda_value(), self.t_var - dt)
            if self.t_var <= self.lambda_value() and self.resets_left > 0:
                self.resets_left -= 1
                self.t_var = 30.0


class Assignment5(System):
    """Convolution (repeatable). f(t) = t, L{g_alpha} = 1/s^alpha, so
    q_t = (f * g_alpha)(t) = t^(alpha+1) / Gamma(alpha+2) and
    q_s = 1/s^(alpha+2) at s = 2. Banked alpha starts at 0 (q_t = t,
    the original growth) and decreases 0.1 per completion to -1
    (q_t = 1), so q_t grows slower on each repeat. Rho rate also takes
    a Pi^0.008 multiplier. Repeat n unlocks at main rho
    e(3000 + round(2000n/9)), so the tenth completion requires
    rho e5000, where Pi reaches its e900 cap."""

    name = "assignment5-convolution"
    goal_dex = 24

    def __init__(self, completions=0, cycle=(3600.0, 60.0)):
        self.completions = completions
        self.alpha = -0.1 * completions
        self.t_var = 0.0
        gate = 3000 + round(2000 * min(completions, 9) / 9)
        td = tau_dex(gate)
        pi_raw = (PI_OFFSET + PI_EXP * td if td <= 100
                  else PI_OFFSET + PI_EXP * 100 + PI_MID_EXP * (td - 100))
        pi_dex = max(0.0, min(PI_CAP_DEX, pi_raw - l10(2)))
        self.pi_mult = float(os.environ.get('LT_A5_PI_EXP', '0.008')) * pi_dex
        super().__init__(cycle=cycle)
        self.max_dt = 60.0  # t itself moves; event dt must not jump it

    def make_variables(self):
        return [
            Var("c1", ExpCost(10, 1.8), 0, False, v_step(1)),
            Var("c2", ExpCost(750, 9), 0, False, v_base(1.8)),
            Var("c3", ExpCost(100, 15), 0, False, v_base(2)),
            Var("c1s", ExpCost(1e4, 3), 1, True,
                lambda level: level * 0.5 * l10(math.e)),
            Var("c2s", ExpCost(1e5, 3, first_free=True), 1, True, v_step(0)),
        ]

    def signed_rates(self):
        v = self.by_name
        if self.laplace:
            qs = -(self.alpha + 2) * l10(2)
            rate = v["c1s"].value + 2 * v["c2s"].value + qs
            return [(NEG, 0), (rate, 1)]
        if self.t_var <= 0:
            q = NEG
        else:
            q = ((self.alpha + 1) * l10(self.t_var)
                 - l10(math.gamma(self.alpha + 2)))
        return [(v["c1"].value + v["c2"].value + v["c3"].value + q
                 + self.pi_mult, 1),
                (NEG, 0)]

    def after_tick(self, dt):
        if not self.laplace:
            self.t_var += dt


ASSIGNMENTS = {
    1: Assignment1,
    2: Assignment2,
    3: Assignment3,
    4: Assignment4,
    5: Assignment5,
}


def run_assignment(number, completions=0, cycle=None, max_time=1e9):
    cls = ASSIGNMENTS[number]
    kwargs = {}
    if number == 5:
        kwargs["completions"] = completions
    if cycle is not None:
        kwargs["cycle"] = cycle
    sim = cls(**kwargs)
    sim.run_until(lambda s: s.max_rho >= s.goal_dex, max_time=max_time)
    return {
        "assignment": number, "goal_dex": sim.goal_dex,
        "reached": sim.max_rho >= sim.goal_dex, "time": sim.time,
        "max_rho_dex": sim.max_rho, "max_lambda_dex": sim.max_lambda,
        "levels": sim.levels(), "transforms": sim.transforms,
    }


def fmt_time(seconds):
    if seconds == float("inf"):
        return "inf"
    if seconds < 3600:
        return f"{seconds / 60:.1f} min"
    if seconds < 86400 * 2:
        return f"{seconds / 3600:.2f} h"
    return f"{seconds / 86400:.2f} days"


def progression(target_dex=10000, cycle=(3600.0, 120.0), a5_spacing=250,
                max_publications=100000, verbose=True):
    """Chain main-system publications and assignment unlocks.

    Unlocks follow theory.js: A1 at Lambda >= e35, A2 at t >= e20,
    A3 at rho >= e1000, A4 at rho >= e2100, A5 at rho >= e3000 and then
    repeated at rho gates e3000..e5000 until alpha = -1.
    Starting an assignment force-publishes, so the main run resets with
    last_pub at the current max rho.
    """
    last_pub = 0.0
    total_time = 0.0
    cleared = 0
    completions = 0
    alpha = 0.0
    next_a5_at = 3000.0
    history = []

    def log(event, dex):
        history.append((total_time, dex, event))
        if verbose:
            print(f"[{fmt_time(total_time):>10}] rho e{dex:.0f}  {event}")

    publications = 0
    while last_pub < target_dex and publications < max_publications:
        sim = MainSystem(last_pub_dex=last_pub, assignments_cleared=cleared,
                         convolution_alpha=alpha, cycle=cycle)
        result = sim.run_publication(target_dex=target_dex)
        total_time += result["time"]
        publications += 1
        new_pub = max(last_pub, result["rho_dex"])
        log(f"publish #{publications} (run {fmt_time(result['time'])}, "
            f"Pi exponent {result['pi_exponent']:.2f})", new_pub)

        # Assignment unlocks checked against this run's maxima.
        def do_assignment(number, label):
            nonlocal total_time, cleared, last_pub
            res = run_assignment(number)
            total_time += res["time"]
            cleared = max(cleared, number)
            last_pub = new_pub
            log(f"Assignment {number} {label} "
                f"({'done' if res['reached'] else 'FAILED'} in "
                f"{fmt_time(res['time'])})", last_pub)
            return res["reached"]

        if cleared < 1 and result["max_lambda_dex"] >= 35:
            if not do_assignment(1, "Trigonometry"):
                break
            continue
        if cleared < 2 and result["max_t_dex"] >= 20:
            if not do_assignment(2, "Time Conundrum"):
                break
            continue
        if cleared < 3 and new_pub >= 1000:
            if not do_assignment(3, "Differential Equations"):
                break
            continue
        if cleared < 4 and new_pub >= 2100:
            if not do_assignment(4, "Unit Step Functions"):
                break
            continue
        if completions < 10 and new_pub >= next_a5_at:
            res = run_assignment(5, completions=completions)
            total_time += res["time"]
            if not res["reached"]:
                log("Assignment 5 Convolution FAILED", new_pub)
                break
            completions += 1
            alpha = -0.1 * completions
            cleared = max(cleared, 5)
            last_pub = new_pub
            next_a5_at = 3000 + round(2000 * min(completions, 9) / 9)
            log(f"Assignment 5 Convolution #{completions} done in "
                f"{fmt_time(res['time'])}, alpha = {alpha:.1f}", last_pub)
            continue
        if new_pub <= last_pub:
            log("stalled: publication made no rho progress", last_pub)
            break
        last_pub = new_pub

    return {
        "target_dex": target_dex, "reached_dex": last_pub,
        "total_time": total_time, "publications": publications,
        "assignments_cleared": cleared, "convolution_completions": completions,
        "alpha": alpha, "history": history,
    }


def parse_cycle(text):
    t_min, s_min = text.split("/")
    return (float(t_min) * 60, float(s_min) * 60)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[1])
    sub = parser.add_subparsers(dest="command", required=True)

    p = sub.add_parser("assignment", help="simulate one assignment run")
    p.add_argument("number", type=int, choices=[1, 2, 3, 4, 5])
    p.add_argument("--completions", type=int, default=0,
                   help="Assignment 5: prior completions (0-9)")
    p.add_argument("--cycle", default=None,
                   help="t/s domain minutes per cycle, e.g. 1/5")

    p = sub.add_parser("main", help="simulate one main publication run")
    p.add_argument("--from-rho", type=float, default=0,
                   help="last publication rho, as dex (e.g. 2100 for e2100)")
    p.add_argument("--assignments", type=int, default=0,
                   help="assignments cleared (0-5)")
    p.add_argument("--alpha", type=float, default=0.0,
                   help="banked convolution alpha (0 to -1)")
    p.add_argument("--cycle", default="60/2",
                   help="t/s domain minutes per cycle, e.g. 60/2")
    p.add_argument("--target", type=float, default=None,
                   help="stop when rho reaches this dex")

    p = sub.add_parser("progression", help="chain publications + assignments")
    p.add_argument("--target", type=float, default=10000)
    p.add_argument("--cycle", default="60/2")
    p.add_argument("--a5-spacing", type=float, default=250,
                   help="dex of rho growth between Convolution repeats")

    args = parser.parse_args(argv)

    if args.command == "assignment":
        cycle = parse_cycle(args.cycle) if args.cycle else None
        res = run_assignment(args.number, completions=args.completions,
                             cycle=cycle)
        print(f"Assignment {args.number}: goal e{res['goal_dex']}, "
              f"{'reached' if res['reached'] else 'NOT reached'} in "
              f"{fmt_time(res['time'])} ({res['transforms']} transforms)")
        print(f"  max rho e{res['max_rho_dex']:.1f}, "
              f"max Lambda e{res['max_lambda_dex']:.1f}")
        print(f"  levels: {res['levels']}")
    elif args.command == "main":
        sim = MainSystem(last_pub_dex=args.from_rho,
                         assignments_cleared=args.assignments,
                         convolution_alpha=args.alpha,
                         cycle=parse_cycle(args.cycle))
        res = sim.run_publication(target_dex=args.target)
        print(f"Main run from e{args.from_rho:.0f}: publish at "
              f"e{res['rho_dex']:.1f} after {fmt_time(res['time'])}")
        print(f"  max Lambda e{res['max_lambda_dex']:.1f}, "
              f"max t e{res['max_t_dex']:.1f}, "
              f"milestones {res['milestones']}, "
              f"Pi exponent {res['pi_exponent']:.2f}")
        print(f"  levels: {res['levels']}")
    elif args.command == "progression":
        res = progression(target_dex=args.target,
                          cycle=parse_cycle(args.cycle),
                          a5_spacing=args.a5_spacing)
        print(f"\nReached e{res['reached_dex']:.0f} / e{args.target:.0f} in "
              f"{fmt_time(res['total_time'])} over "
              f"{res['publications']} publications, "
              f"{res['assignments_cleared']} assignments cleared, "
              f"alpha {res['alpha']:.1f}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
