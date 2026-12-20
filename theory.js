import { ExponentialCost, FirstFreeCost, FreeCost, LinearCost } from "../api/Costs";
import { Localization } from "../api/Localization";
import { parseBigNumber, BigNumber } from "../api/BigNumber";
import { theory } from "../api/Theory";
import { Utils } from "../api/Utils";
import { log } from "../../../Downloads/TheorySDK.Win.1.4.29/api/Utils";

var id = "LT";
var name = "Laplace Transforms";
// Candidate 2 (2026-12-20, local only, unpushed): tau slope
// 0.05 to rho e5000, then 250 + 0.07(r - 5000), capping at
// e600 tau at rho e10000. Pi = Psi * A * min(tau^3/2, 10^900),
// Psi OoM = 590 * max(0, tauOoM - 315) / 285 after the first
// Assignment 7 hand-in, and A pays instantly on hand-in with
// log10 A = 32.4 * (1 - exp(-12.88 * (sqrt(n + 4) - 2) / 32.4)),
// n = tiers handed in. Main costs use the static chained form
// in init (chainedCost).
const piCapDex = 900;
var getTauDex = (rhoDex) => rhoDex <= 5000 ? 0.05 * rhoDex
    : Math.min(600, 250 + 0.07 * (rhoDex - 5000));
var getRhoDexFromTauDex = (tauDex) => tauDex <= 250 ? tauDex / 0.05
    : 5000 + (Math.min(tauDex, 600) - 250) / 0.07;
var description = "A custom theory based on Laplace transforms.";
var authors = "Gaunter#1337";
var version = "1.6.87-test-sped-up";
var currency;

// ---- Popup UI design helpers (SDK: Frame/Box/Button/Label properties) ----
var uiAccent = () => Color.fromHex("#D97706"); // amber: readable on light, grey and dark themes
var uiCard = (children) => ui.createFrame({
    cornerRadius: 12, hasShadow: false,
    borderColor: Color.BORDER, backgroundColor: Color.MEDIUM_BACKGROUND,
    padding: new Thickness(12, 10, 12, 10), margin: new Thickness(0, 4, 0, 4),
    content: ui.createStackLayout({ spacing: 8, children: children })
});
var uiHeading = (text) => ui.createLabel({
    text: text, fontSize: 15, fontAttributes: FontAttributes.BOLD,
    textColor: uiAccent(), horizontalTextAlignment: TextAlignment.CENTER,
    margin: new Thickness(0, 2, 0, 2)
});
var uiDivider = () => ui.createBox({
    heightRequest: 1, color: uiAccent(), opacity: 0.5,
    margin: new Thickness(8, 4, 8, 4)
});
var uiInfo = (text) => ui.createLatexLabel({ text: text, fontSize: 13 });
var uiPrimaryButton = (text, onClicked) => ui.createButton({
    text: text, onClicked: onClicked, cornerRadius: 10, borderWidth: 1,
    borderColor: uiAccent(), backgroundColor: Color.LIGHT_BACKGROUND,
    textColor: Color.TEXT, fontSize: 15, heightRequest: 48,
    margin: new Thickness(0, 4, 0, 4)
});
var uiMenuButton = (labelText, onTap) => ui.createFrame({
    cornerRadius: 10, hasShadow: false, heightRequest: 48,
    borderColor: uiAccent(), backgroundColor: Color.LIGHT_BACKGROUND,
    padding: new Thickness(10, 6, 10, 6), margin: new Thickness(0, 3, 0, 3),
    content: ui.createLatexLabel({
        horizontalTextAlignment: TextAlignment.CENTER,
        verticalTextAlignment: TextAlignment.CENTER,
        text: labelText,
    }),
    onTouched: (e) => { if (e.type.isReleased()) onTap(); },
});

var uiNoteLabel = (noteText) => ui.createLabel({
    text: noteText, fontSize: 15, lineHeight: 1.4,
    fontFamily: FontFamily.CMU_REGULAR, fontAttributes: FontAttributes.ITALIC,
    textColor: Color.TEXT, padding: new Thickness(4, 2, 4, 2),
});

var uiRewardNoteLabel = (noteText) => ui.createLatexLabel({ text: noteText, fontSize: 15 });

var uiMenuStack = (children) => ui.createStackLayout({
    spacing: 6, padding: new Thickness(6, 4, 6, 4), children: children
});
var laplaceActive = false;
var activeSystemId = 0;
var systems = []
var timer = 0;
var c1Exponent, piExponent, challengeUnlock, laplaceTransformUnlock, lambdaBase;
var tDomainTime = 1;
var sDomainTime = 1;
var automationEnabled = false;
var isChallengeCleared = [0, 0, 0, 0, 0, 0, 0]
// Assignment 5 (Convolution) is repeatable: each completion decreases the
// banked alpha by 0.1, to a minimum of -1. The more alpha has decreased,
// the higher the exponent on Pi in the main system's Lambda equation:
// exponent = 0.1 + 0.1 * piExponent.level - 0.3 * convolutionAlpha,
// so a maxed alpha (-1) adds +0.3 to that exponent.
var convolutionAlpha = 0;
var bestMaxRhoDex = [0,0,0,0,0,0,0,0]; // best max rho per assignment, for menu display
// Assignment 6 reward: resonance in the main equation. Firing impulses
// in phase with the oscillator builds amplitude R (capped, cap raised
// by a permanent upgrade); rho production is multiplied by e^R.
var resonancePhase = Math.PI; // initial phase: cos = -1, swings to peak
var resonanceAmplitude = 0;
var resonanceCapUpgrade;
var mainFireUpgrade;
var resonanceOmegaUpgrade;
var resonanceGammaUpgrade;
var getResonanceOmega = () => 1;
var getResonanceGamma = () => 0.02 * Math.pow(0.95, resonanceGammaUpgrade ? resonanceGammaUpgrade.level : 0);
var getResonanceCap = () => 10 + 2 * (resonanceCapUpgrade ? resonanceCapUpgrade.level : 0);
// Impulse swing scales with the cap, so R caps in a similar number of
// well-timed presses at any cap level.
var getResonanceSwing = () => getResonanceCap() / 5;
// Resonance floor schedule: 15% of R_cap per Convolution layer
// for layers 1-6 (90% at layer 6), then +2.5% for layers 7-10,
// reaching 100% at alpha = -1.
var getResonanceFloorFraction = () => {
    let conv = getConvolutionCompletions();
    return Math.min(1, conv <= 6 ? 0.15 * conv : 0.9 + 0.025 * (conv - 6));
};
var getResonanceFloor = () => isChallengeCleared[5] ? getResonanceCap() * getResonanceFloorFraction() : 0;
var fireResonanceImpulse = () => {
    if (!isChallengeCleared[5] || activeSystemId != 0) return;
    resonanceAmplitude = Math.max(getResonanceFloor(), Math.min(getResonanceCap(),
        resonanceAmplitude + getResonanceSwing() * Math.cos(resonancePhase)));
    resonancePhase = Math.PI; // reset to initial phase: find the rhythm
};
var getConvolutionCompletions = () => Math.round(-convolutionAlpha * 10);
// Assignment 7 endgame (Candidate 2): Pi = Psi * A *
// min(tau^3/2, 10^900). Psi OoM = 590 * max(0, tauOoM - 315)
// / 285, revealed after the first hand-in (Psi = 1 until tau
// passes e315, rho about e5929, so no jump on unlock), carrying
// 590 OoM at tau e600. A pays instantly on hand-in, no gradual
// release and no chunk gates: log10 A = 32.4 * (1 - exp(-12.88
// * (sqrt(n + 4) - 2) / 32.4)), a square root inside a soft
// ceiling of 32.4 OoM, so bulk farming stays allowed but A can
// never exceed the ceiling. Main-variable costs are the static
// chained form (see chainedCost in init): slope multiplier
// 1.0155 past each threshold, then segments steepening by
// x1.005 per segment. Simulator total: idle 324.7d, maximum
// effort 265.7d (static_candidates_2026-12-20.md).
var phiDex = 0; // legacy save compat only
var lastA7MainDex = 0;
var a7Completions = 0;
var aDexReleased = 0; // legacy save compat only; A is instant now
// ---- CHEAT MENU (test branch only; never merge to assignments-5-7) ----
// Main-game speed multiplier, adjustable 1-1000 in the cheat menu.
// Assignments always run in real time; resonance phase/decay and the
// Laplace automation timer also stay real-time (see tick). The
// A-release toggle is retained for save compatibility; A pays
// instantly now, so it no longer changes anything.
var cheatSpeed = 1000;
var cheatScaleRelease = true;
var cheatSlots = [null, null, null]; // custom save slots (JSON strings)
// A7 q_t multiplier decays every tick: q_t^* = lambda^{exp(-t/T)},
// T = 900s, so ln q_t = integral ln(lambda) exp(-t/T) dt is bounded
// by T ln(lambda_max). Lambda = 1 + 0.03 * level (cap 30, base
// 1.9) plus the Psi boost 1.9 * (10^(0.00105 * Psi OoM) - 1), so
// lambda_max = 1.9 * 10^(0.00105 * 590) = 7.91 at Psi 590 OoM.
// Ceiling invariant: T * log10(lambda_max) = 808 OoM, about 4192
// OoM below the rho e5000 unlock before c1c2 terms, so A7 rho can
// never approach the main game. Psi is hidden until the first
// hand-in, matching the simulator.
const a7DecaySeconds = 900;
const a7LambdaBase = 1.9;
const a7LambdaPerLevel = 0.03;
const a7LambdaCoupling = 0.00105;
const a7LambdaMax = a7LambdaBase * Math.pow(10, a7LambdaCoupling * 590);
const a7MaxLnQT = a7DecaySeconds * Math.log(a7LambdaMax);
const a7CeilingDex = 32.4;
var getPsiDex = (tauDex) => a7Completions > 0 ? 590 * Math.min(1, Math.max(0, tauDex - 315) / 285) : 0;
var getADexForTiers = (n) => a7CeilingDex * (1 - Math.exp(-12.88 * (Math.sqrt(Math.max(0, n) + 4) - 2) / a7CeilingDex));
var getADex = () => getADexForTiers(a7Completions);
var getATargetDex = () => getADex(); // legacy name; A is instant
var getA7LambdaBoost = () => a7Completions > 0
    ? a7LambdaBase * (Math.pow(10, a7LambdaCoupling * getPsiDex(getTauDex(getMainRhoDex()))) - 1)
    : 0;
var getMainRhoDex = () => getRhoDexFromTauDex(theory.tau.max(BigNumber.ONE).log10().toNumber());
var getPiExponent = () => 0.1 + piExponent.level * 0.1;

const parseBigNumBSF = (str) => {
    try {
        return BigNumber.fromBase64String(str);
    }
    catch {
        return parseBigNumber(str);
    }
};

// Gamma function for x > 0 (Lanczos approximation), needed for
// q_t = t^(alpha + 1) / Gamma(alpha + 2) in Assignment 5, where
// alpha decreases from 0 to -1 so x = alpha + 2 ranges over [1, 2].
const gamma = (x) => {
    if (x < 0.5) {
        return Math.PI / (Math.sin(Math.PI * x) * gamma(1 - x));
    }
    const coefficients = [
        0.99999999999980993, 676.5203681218851, -1259.1392167224028,
        771.32342877765313, -176.61502916214059, 12.507343278686905,
        -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7
    ];
    x -= 1;
    let a = coefficients[0];
    const t = x + 7.5;
    for (let i = 1; i < coefficients.length; i++) {
        a += coefficients[i] / (x + i);
    }
    return Math.sqrt(2 * Math.PI) * Math.pow(t, x + 0.5) * Math.exp(-t) * a;
};

// stolen from magnetic fields
const getTimeString = (time) => {
    let minutes = Math.floor(time / 60);
    let seconds = time - minutes*60;
    let timeString;
    if(minutes >= 60)
    {
        let hours = Math.floor(minutes / 60);
        if (hours >= 24)
        {
            let days = Math.floor(hours / 24);
            hours -= days*24;
            minutes -= hours*60 + days*60*24;
            timeString = `
                ${days}d  
                ${hours}:${
                minutes.toString().padStart(2, '0')}:${
                seconds.toFixed(1).padStart(4, '0')}`;
        }
        else {
            minutes -= hours*60;
            timeString = `${hours}:${
            minutes.toString().padStart(2, '0')}:${
            seconds.toFixed(1).padStart(4, '0')}`;
        }
    }
    else
    {
        timeString = `${minutes.toString()}:${
        seconds.toFixed(1).padStart(4, '0')}`;
    }
    return timeString;
};

var init = () => {
    currency = theory.createCurrency();
    laplaceCurrency = theory.createCurrency("Λ", "\\Lambda");

    getCustomCost = (total) => total + 1; // tau dex; milestones every e20 rho
    
    /////////////////////
    // Permanent Upgrades
    theory.createPublicationUpgrade(1, currency, 1e7);
    theory.createBuyAllUpgrade(2, currency, 1e10);
    theory.createAutoBuyerUpgrade(3, currency, 1e15);

    {
        laplaceTransformUnlock = theory.createPermanentUpgrade(4, currency, new LinearCost(1e4, 0));
        laplaceTransformUnlock.maxLevel = 1;
        laplaceTransformUnlock.getDescription = (_) => Localization.getUpgradeUnlockDesc("\\text{Laplace transformation}");
        laplaceTransformUnlock.getInfo = (_) => Utils.getMath("\\mathcal{L}\\{q_t\\} = \\int_{0}^{\\infty} q_t e^{-st} \\, dt");
    }

    {
        resonanceCapUpgrade = theory.createPermanentUpgrade(5, currency,
            new ExponentialCost(BigNumber.TEN.pow(3300), 500 / Math.log10(2)));
        resonanceCapUpgrade.getDescription = (_) => "Increase resonance cap by 2 and impulse swing proportionally";
        resonanceCapUpgrade.getInfo = (_) => Utils.getMath("R_{\\max} = " + getResonanceCap() + ", \\ \\Delta R = " + getResonanceSwing() + " \\cos\\theta");
        resonanceCapUpgrade.isAvailable = false;
        resonanceCapUpgrade.maxLevel = 4; // last cost e4800; Convolution 10 raises limit by 3
        resonanceOmegaUpgrade = theory.createPermanentUpgrade(6, currency,
            new ExponentialCost(BigNumber.TEN.pow(3400), 500 / Math.log10(2)));
        resonanceOmegaUpgrade.getDescription = (_) => "Increase resonance frequency";
        resonanceOmegaUpgrade.getInfo = (_) => Utils.getMath("\\omega = 1.05^{" + resonanceOmegaUpgrade.level + "}");
        resonanceOmegaUpgrade.isAvailable = false;
        resonanceGammaUpgrade = theory.createPermanentUpgrade(7, currency,
            new ExponentialCost(BigNumber.TEN.pow(3500), 500 / Math.log10(2)));
        resonanceGammaUpgrade.getDescription = (_) => "Decrease resonance damping";
        resonanceGammaUpgrade.getInfo = (_) => Utils.getMath("\\gamma = 0.02 \\cdot 0.95^{" + resonanceGammaUpgrade.level + "}");
        resonanceGammaUpgrade.isAvailable = false;
        resonanceGammaUpgrade.maxLevel = 5; // costs e3500..e5500; next would be e6000, after Convolution 10 makes decay moot
        mainFireUpgrade = theory.createSingularUpgrade(8, currency, new FreeCost());
        mainFireUpgrade.description = Utils.getMath("\\text{Fire Impulse}");
        mainFireUpgrade.info = Utils.getMath("\\text{Fire Impulse}");
        mainFireUpgrade.bought = (_) => { fireResonanceImpulse(); mainFireUpgrade.level = 0; };
        mainFireUpgrade.isAvailable = false;
    }

    theory.setMilestoneCost(new CustomCost(total => BigNumber.from(getCustomCost(total))));
    ////////////// ///////
    // Milestone Upgrades
    {
        c1Exponent = theory.createMilestoneUpgrade(0, 3);
        c1Exponent.getDescription = (_) => Localization.getUpgradeIncCustomExpDesc("c_{1}", 0.05);
        c1Exponent.getInfo = (_) => Localization.getUpgradeIncCustomExpInfo("c_{1}", "0.05");
        c1Exponent.boughtOrRefunded = (_) => { theory.invalidatePrimaryEquation(); };
        c1Exponent.canBeRefunded = () => challengeUnlock.level === 0;
    }
    {
        piExponent = theory.createMilestoneUpgrade(1, 4);
        piExponent.getDescription = (_) => Localization.getUpgradeIncCustomExpDesc("\\Pi", "0.1");
        piExponent.getInfo = (_) => Localization.getUpgradeIncCustomExpInfo("\\Pi", "0.1");
        piExponent.boughtOrRefunded = (_) => { theory.invalidatePrimaryEquation(); };
        piExponent.canBeRefunded = () => challengeUnlock.level === 0;
    }
    {
        lambdaBase = theory.createMilestoneUpgrade(2, 2);
        lambdaBase.getDescription = (_) => "Multiply λ base by 10";
        lambdaBase.getInfo = (_) => "Multiply λ base by 10";
        lambdaBase.boughtOrRefunded = (_) => { theory.invalidatePrimaryEquation(); };
        lambdaBase.canBeRefunded = () => challengeUnlock.level === 0;
    }
    {
        challengeUnlock = theory.createMilestoneUpgrade(3, 1);
        challengeUnlock.getDescription = (_) => ("Unlock assignments");
        challengeUnlock.getInfo = (_) => ("Unlock assignments");
        challengeUnlock.canBeRefunded = () => false;
    }

    // Takes an upgrade within each system and converts it into a purchasable theory upgrade
    var upgradeFactory = (systemId, upgrade, system) => {
        let temp = theory.createUpgrade(100 * systemId + upgrade.internalId, upgrade.laplaceUpgrade == true ?  laplaceCurrency : currency , upgrade.costModel);
        temp.getDescription = upgrade.description;
        temp.getInfo = upgrade.info;
        // Any new upgrades defined this way will be set to false by default and will be available only when the system is active
        temp.isAvailable = false;
        if (upgrade.maxLevel) temp.maxLevel = upgrade.maxLevel;
        if(!upgrade.refundable) temp.canBeRefunded = (_) => false;
        // ensures purchases subtract from system currency also
        temp.bought = (amount) => {
            if(temp.level - amount >= 0 && upgrade.laplaceUpgrade == false){
                if(!upgrade.isSuperExponentialCost) {
                    system.currency -= upgrade.costModel.getSum(temp.level - amount, temp.level).min(system.currency);
                }
                else{
                    // Because the cost scaling is so sharp, assume the cumulative cost equals the cost of the highest level purchased
                    system.currency -= upgrade.costModel.getCost(temp.level - 1).min(system.currency);
                }
            }
            else if(temp.level - amount >= 0 && upgrade.laplaceUpgrade == true){
                if(!upgrade.isSuperExponentialCost) {
                    system.laplaceCurrency -= upgrade.costModel.getSum(temp.level - amount, temp.level).min(system.laplaceCurrency);
                }
                else{
                    system.laplaceCurrency -= upgrade.costModel.getCost(temp.level - 1).min(system.laplaceCurrency);
                }
            }
        }

        temp.refunded = (amount) => {
            if(amount - temp.level >= 0 && upgrade.laplaceUpgrade == false){
                if(!upgrade.isSuperExponentialCost) {
                    system.currency += upgrade.costModel.getSum(temp.level, amount - temp.level);
                }
                else{
                    // Because the cost scaling is so sharp, assume the cumulative cost equals the cost of the highest level purchased
                    system.currency += upgrade.costModel.getCost(temp.level);
                }
            }
            else if(amount - temp.level >= 0 && upgrade.laplaceUpgrade == true){
                log(amount - temp.level)
                log(temp.level)
                if(!upgrade.isSuperExponentialCost) {
                    system.laplaceCurrency += upgrade.costModel.getSum(temp.level, amount - temp.level);
                }
                else{
                    system.laplaceCurrency += upgrade.costModel.getCost(temp.level);
                }
            }
        }
        
        return temp;
    }

    // Defines the super exponential cost model
    class SuperExponentialCost{
        constructor(initialCost, firstIncrease, increment) {
            this.initialCost = BigNumber.from(initialCost);
            this.firstIncrease = BigNumber.from(firstIncrease).log10();
            this.increment = BigNumber.from(increment).log10();
        }

        getCostFunction(){
            return (level) => {
                return this.initialCost * BigNumber.TEN.pow(level / 2 * (2 * this.firstIncrease + (level - 1) * this.increment));
            }
        }

        parseCustomCost(){
            return new CustomCost(this.getCostFunction())
        }
    }
    // Main-variable costs, static chained form (Candidate 2):
    // one fixed function of level, same in every run, no save
    // state. Cost OoM is continuous at every boundary:
    //   level < thr:        slope = log10(growth) per level
    //   thr to thr + off:   slope = 1.0155 * log10(growth)
    //   segment j past that, each seg levels wide:
    //                       slope = 1.0155 * 1.005^j * log10(growth)
    // Segment 0 is unsteepened, so steepening effectively starts
    // one segment in (cost about e8550 for rho variables).
    // off/seg are given in OoM of unsteepened cost and converted
    // to levels: rho variables off 5600, seg 500; Lambda
    // variables off 1579, seg 132. Built as right-nested
    // CompositeCost segments so bulk buying stays analytical.
    // 12 segments cover cost past e14000 (rho) / e3700 (Lambda);
    // the final segment is open-ended at its slope.
    var chainedCost = (baseDex, growth, threshold, offOoM, segOoM, firstFree) => {
        let incDex = Math.log10(growth);
        let off = Math.round(offOoM / incDex);
        let seg = Math.max(1, Math.round(segOoM / incDex));
        let segments = 12;
        // Dex at the start of the chained segments.
        let dexAt = (level) => baseDex + incDex * Math.min(level, threshold)
            + 1.0155 * incDex * Math.max(0, Math.min(level, threshold + off) - threshold);
        let chainDex = dexAt(threshold + off);
        // Build segments from last to first. Segment j starts at
        // chainDex plus the accumulated width of earlier segments.
        let segStartDex = [];
        let acc = chainDex;
        for (let j = 0; j < segments; j++) {
            segStartDex.push(acc);
            acc += seg * 1.0155 * Math.pow(1.005, j) * incDex;
        }
        let cost = new ExponentialCost(BigNumber.TEN.pow(segStartDex[segments - 1]),
            Math.log2(Math.pow(growth, 1.0155 * Math.pow(1.005, segments - 1))));
        for (let j = segments - 2; j >= 0; j--) {
            cost = new CompositeCost(seg,
                new ExponentialCost(BigNumber.TEN.pow(segStartDex[j]),
                    Math.log2(Math.pow(growth, 1.0155 * Math.pow(1.005, j)))),
                cost);
        }
        // Unsteepened stretch past the threshold.
        cost = new CompositeCost(off,
            new ExponentialCost(BigNumber.TEN.pow(dexAt(threshold)),
                Math.log2(Math.pow(growth, 1.0155))),
            cost);
        if (firstFree) {
            // Level 0 free; levels 1..threshold follow the plain
            // exponential from baseDex (c2s: base e5, growth 3,
            // threshold 1100, so level 1101 costs e(5+1100*log10 3)).
            // CompositeCost counts levels in the first branch, so
            // threshold + 1 levels (0..threshold) go there.
            return new CompositeCost(threshold + 1,
                new FirstFreeCost(new ExponentialCost(BigNumber.TEN.pow(baseDex), Math.log2(growth))),
                cost);
        }
        return new CompositeCost(threshold,
            new ExponentialCost(BigNumber.TEN.pow(baseDex), Math.log2(growth)),
            cost);
    };
    var rhoCost = (baseDex, growth, threshold) => chainedCost(baseDex, growth, threshold, 5600, 500, false);
    var lambdaCost = (baseDex, growth, threshold) => chainedCost(baseDex, growth, threshold, 1579, 132, false);
    // Defines systems used within the theory including main equation and challenges
    // Abstract Class
    class System {
        systemId;
        upgrades = [];
        currency = BigNumber.ZERO;
        laplaceCurrency = BigNumber.ZERO;

        tick(elapsedTime, multiplier) { return; }

        getInternalState() {
            return JSON.stringify({
                currency: this.currency.toBase64String(),
                laplaceCurrency: this.laplaceCurrency.toBase64String()
            })
        }

        setInternalState(state) {
            let values = JSON.parse(state)
            this.currency = parseBigNumBSF(values.currency)
            this.laplaceCurrency = parseBigNumBSF(values.currency)
        }

        primaryEquation() {
            return ""
        }

        secondaryEquation() {
            return ""
        }

        tertiaryEquation() {
            return ""
        }

        getSystemId() {
            return this.systemId;
        }

        getCurrency() {
            return this.currency;
        }
        processPublish() {
            return;
        }
    }
    class ChallengeOne extends System{
        constructor(){
            super();
            this.systemId = 1;
            this.name = "Trigonometry";
            this.t = 0;
            this.isUnlocked = false;
            this.R = BigNumber.ZERO,
            this.I = BigNumber.ZERO,
            this.realS = BigNumber.ONE;
            this.imagS = BigNumber.ZERO;
            this.denominator = BigNumber.ONE;
            this.currency = BigNumber.ZERO;
            this.laplaceCurrency = BigNumber.ZERO;
            this.maxRho = BigNumber.TEN.pow(0);
            this.goal = BigNumber.from(1e20);
            this.isPaused = false;
            this.valueOfTText = () => Utils.getMath("t = " + this.t.toPrecision(3))
            this.tSlider = ui.createSlider({
                minimum: 0,
                maximum: 64,
                value: 0,
                onValueChanged: () => {
                    this.t = Math.floor(this.tSlider.value) / 32;
                    Utils.getMath("t = " + this.t.toPrecision(3));
                }
            });
            this.pauseSwitch = ui.createSwitch({
                isToggled: () => this.isPaused,
                onToggled: () => this.isPaused = !this.isPaused
            })
            this.menu = this.createTSliderMenu()

            this.c1 = {
                internalId: 1,
                description: (_) => Utils.getMath("c_{1} = " + this.getC1(this.c1.upgrade.level)),
                info: (amount) => Utils.getMathTo("c_{1} = " + this.getC1(this.c1.upgrade.level), "c_{1} = " + this.getC1(this.c1.upgrade.level + amount)),
                costModel: new ExponentialCost(10, Math.log2(1.8)),
                laplaceUpgrade: false,
            }

            this.c2 = {
                internalId: 2,
                description: (_) => Utils.getMath("c_{2} = 1.8^{" + this.c2.upgrade.level + "}"),
                info: (amount) => Utils.getMathTo("c_{2} = " + this.getC2(this.c2.upgrade.level), "c_{2} = " + this.getC2(this.c2.upgrade.level + amount)),
                costModel: new ExponentialCost(750, Math.log2(9)),
                laplaceUpgrade: false
            }
            this.c3 = {
                internalId: 3,
                description: (_) => Utils.getMath("c_{3} = \\phi^{" + this.c3.upgrade.level + "}"),
                info: (amount) => Utils.getMathTo("c_{3} = " + this.getC3(this.c3.upgrade.level), "c_{3} = " + this.getC3(this.c3.upgrade.level + amount)),
                costModel: new ExponentialCost(10000, Math.log2(22)),
                laplaceUpgrade: false
            }
            this.c1s = {
                internalId: 4,
                description: (_) => Utils.getMath("c_{1s} = 2^{" + this.c1s.upgrade.level + "}"),
                info: (amount) => Utils.getMathTo("c_{1s} = " + this.getC1S(this.c1s.upgrade.level), "c_{1s} = " + this.getC1S(this.c1s.upgrade.level + amount)),
                costModel: new ExponentialCost(2000, Math.log2(10)),
                laplaceUpgrade: true
            }

            this.c2s = {
                internalId: 5,
                description: (_) => Utils.getMath("c_{2s} = (-1.5)^{" + this.c2s.upgrade.level + "}"),
                info: (amount) => Utils.getMathTo("c_{2s} = " + this.getC2S(this.c2s.upgrade.level), "c_{2s} = " + this.getC2S(this.c2s.upgrade.level + amount)),
                costModel: new ExponentialCost(500, Math.log2(4)),
                laplaceUpgrade: true    
            }

            this.lambda = {
                internalId: 6,
                description: (_) => Utils.getMath("\\lambda = (-3)^{" + this.lambda.upgrade.level + "}"),
                info: (amount) => Utils.getMathTo("\\lambda = " + this.getLambda(this.lambda.upgrade.level), 
                "\\lambda = " + this.getLambda(this.lambda.upgrade.level + amount)),
                costModel: new ExponentialCost(10, Math.log2(10)),
                laplaceUpgrade: true    
            }

            this.upgrades = [this.c1, this.c2, this.c3, this.c1s, this.c2s, this.lambda];
            for (var upgrade of this.upgrades) {
                let temp = upgradeFactory(this.systemId, upgrade, this);
                // this creates a 'pointer' to the real upgrade within the object instance
                upgrade.upgrade = temp;
            }
        }

        unlockCondition() {
            return systems[0].laplaceCurrency >= BigNumber.from(1e35);
        }

        unlockConditionLatex() {
            return `\\Lambda \\geq 10^{35}`;
        }

        rewardsList() {
            return [
                `Unlock Laplace Transform automation options.`,
                `Additionally, each challenge completion increases $\\lambda$ base by 100.`,
            ];
        }

        isCleared(){
            return this.maxRho >= this.goal;
        }

        getC1(level) { return Utils.getStepwisePowerSum(level, 2, 10, 1); }
        getC2(level) { return BigNumber.from(1.8).pow(level); }
        getC3(level) { return BigNumber.from(1.618033988749894).pow(level); }
        getC1S(level) { return BigNumber.TWO.pow(level); }
        getC2S(level) { return (-1) ** level * BigNumber.from(1.5).pow(level); }
        getLambda(level) { return (-1) ** level * BigNumber.from(3).pow(level); }
        getRQs() { return this.denominator != BigNumber.ZERO? this.denominator.pow(-1) * (1 + this.realS) : BigNumber.ZERO}
        getIQs() { return this.denominator != BigNumber.ZERO? this.denominator.pow(-1) * (-1 * this.imagS) : BigNumber.ZERO}
        tick(elapsedTime, _) {
            let dt = elapsedTime;
            if (laplaceActive){
                this.realS = parseFloat(Math.cos(2 * Math.PI * this.t).toFixed(3));
                this.imagS = parseFloat(Math.sin(2 * Math.PI * this.t).toFixed(3));
                this.denominator = BigNumber.from((1 + this.realS) ** 2 + this.imagS ** 2);
                if (!this.isPaused) {
                    this.R += this.getC1S(this.c1s.upgrade.level) * (1 - this.getRQs()) * dt;
                    this.I += this.getC2S(this.c2s.upgrade.level) / (1.1 - this.getIQs()) * dt;
                    this.laplaceCurrency += this.R * this.I * this.getC3(this.c3.upgrade.level) * dt;
                }
            }
            else if (!this.isPaused){
                this.currency += this.getC1(this.c1.upgrade.level) * this.getC2(this.c2.upgrade.level) 
                * this.getLambda(this.lambda.upgrade.level) * BigNumber.from(Math.sin(Math.PI * this.t)) * dt
            }
            // else do nothing
            if (this.currency > this.maxRho){
                this.maxRho = this.currency
            }
        }

        createTSliderMenu() {
            let menu = ui.createPopup({
                isPeekable: true,
                title: "Value of t Adjustment",
                content: uiMenuStack([
                    uiHeading("Trigonometry"),
                    uiCard([
                        ui.createLatexLabel({ text: this.valueOfTText }),
                        this.tSlider,
                    ]),
                    uiDivider(),
                    uiCard([
                        ui.createLabel({ text: "Pause Challenge", fontSize: 14, horizontalTextAlignment: TextAlignment.CENTER }),
                        this.pauseSwitch
                    ])
                ])
            });

            return menu;
        }

        primaryEquation() {
            theory.primaryEquationHeight = 82;
            let result = "\\begin{matrix}";
            if (!laplaceActive) {
                result += "\\dot{\\rho} = c_{1} c_{2} \\lambda q_t \\\\";
                result += "q_t = \\sin(\\pi t)";
            }
            else {
                result += "\\dot{\\Lambda} = c_{3} R I";
                result += "\\\\ \\dot{R} = c_{1s}(1 - \\operatorname{Re}(q_s)), \\ \\dot{I} = \\frac{c_{2s}}{1.1 - \\operatorname{Im}(q_s)}";
                result += "\\\\ q_s = \\frac{1}{s^{2} + 1}";
            }
            result += "\\end{matrix}"
            return result;
        }

        secondaryEquation() {
            theory.secondaryEquationHeight = 75;
            theory.secondaryEquationScale = 1.4;
            if (laplaceActive) {
                // Equation while under Laplace transform
                let result = "\\begin{matrix}"
                result += "s = e^{i\\pi t}";
                result += "\\\\ \\operatorname{Re}(q_s) = " + this.getRQs() + ", \\ \\operatorname{Im}(q_s) = " + this.getIQs()
                result += "\\end{matrix}"
                return result
            }
            else {
                // Default case
                let result = "\\begin{matrix}"
                result += "\\sin(\\pi t) = " + BigNumber.from(Math.sin(Math.PI * this.t))
                result += "\\\\ \\rho_{\\max} = " + this.maxRho.toString()
                result += "\\end{matrix}"
                return result;
            }
        }

        tertiaryEquation() {
            let result = "t = " + this.t.toString();
            if(laplaceActive){
                result += ", \\ R = " + this.R + ", \\ I = " + this.I
            }
            return result;
        }

        getInternalState() {
            return JSON.stringify({
                t: `${this.t}`,
                R: `${this.R.toBase64String()}`,
                I: `${this.I.toBase64String()}`,
                isPaused: `${this.isPaused}`,
                isUnlocked: `${this.isUnlocked}`,
                currency: `${this.currency.toBase64String()}`,
                laplaceCurrency: `${this.laplaceCurrency.toBase64String()}`,
                maxRho: `${this.maxRho.toBase64String()}`
            })
        }

        setInternalState(state) {
            let values = JSON.parse(state);
            if(values.t) { this.t = parseFloat(values.t); this.tSlider.value = this.t; }
            if(values.R) this.R = parseBigNumBSF(values.R);
            if(values.I) this.I = parseBigNumBSF(values.I);
            if(values.isPaused) { this.isPaused = values.isPaused == "true"; this.pauseSwitch.isToggled = values.isPaused == "true"; }
            if(values.isUnlocked) { this.isUnlocked = values.isUnlocked == "true"; }
            if(values.currency) this.currency = parseBigNumBSF(values.currency);
            if(values.laplaceCurrency) this.laplaceCurrency = parseBigNumBSF(values.laplaceCurrency);
            if(values.maxRho) this.maxRho = parseBigNumBSF(values.maxRho);
        }

        processPublish(){
            resetUpgrades(this.upgrades);
            this.t = 0;
            this.tSlider.value = this.t;
            this.currency = BigNumber.ZERO;
            this.laplaceCurrency = BigNumber.ZERO;
            this.R = BigNumber.ZERO;
            this.I = BigNumber.ZERO;
        }
    }

    class ChallengeTwo extends System{
        constructor(){
            super();
            this.systemId = 2;
            this.name = "Time Conundrum";
            this.t = BigNumber.FIVE;
            this.q = BigNumber.ZERO;
            this.isUnlocked = false;
            this.currency = BigNumber.ZERO;
            this.laplaceCurrency = BigNumber.ZERO;
            this.maxRho = BigNumber.TEN.pow(0);
            this.goal = BigNumber.from(1e25);

            this.c1 = {
                internalId: 1,
                description: (_) => Utils.getMath("c_{1} = " + this.getC1(this.c1.upgrade.level)),
                info: (amount) => Utils.getMathTo("c_{1} = " + this.getC1(this.c1.upgrade.level), "c_{1} = " + this.getC1(this.c1.upgrade.level + amount)),
                costModel: new FirstFreeCost(new ExponentialCost(1e1, Math.log2(1.8))),
                laplaceUpgrade: false,
            }

            this.c2 = {
                internalId: 2,
                description: (_) => Utils.getMath("c_{2} = 1.8^{" + this.c2.upgrade.level + "}"),
                info: (amount) => Utils.getMathTo("c_{2} = " + this.getC2(this.c2.upgrade.level), "c_{2} = " + this.getC2(this.c2.upgrade.level + amount)),
                costModel: new ExponentialCost(1e2, Math.log2(12)),
                laplaceUpgrade: false
            }
            this.n = {
                internalId: 3,
                description: (_) => Utils.getMath("n = " + this.getN(this.n.upgrade.level)),
                info: (amount) => Utils.getMathTo("n = " + this.getN(this.n.upgrade.level), "n = " + this.getN(this.n.upgrade.level + amount)),
                costModel: new ExponentialCost(1e3, Math.log2(5e2)),
                maxLevel: 4,
                laplaceUpgrade: false
            }
            this.c1s = {
                internalId: 4,
                description: (_) => Utils.getMath("c_{1s} = " + this.getC1S(this.c1s.upgrade.level)),
                info: (amount) => Utils.getMathTo("c_{1s} = " + this.getC1S(this.c1s.upgrade.level), "c_{1s} = " + this.getC1S(this.c1s.upgrade.level + amount)),
                costModel: new FirstFreeCost(new ExponentialCost(50, Math.log2(1.8))),
                laplaceUpgrade: true
            }

            this.c2s = {
                internalId: 5,
                description: (_) => Utils.getMath("c_{2s} = 2^{" + this.c2s.upgrade.level + "}"),
                info: (amount) => Utils.getMathTo("c_{2s} = " + this.getC2S(this.c2s.upgrade.level), "c_{2s} = " + this.getC2S(this.c2s.upgrade.level + amount)),
                costModel: new FirstFreeCost(new ExponentialCost(11, Math.log2(11))),
                laplaceUpgrade: true    
            }

            this.lambda = {
                internalId: 6,
                description: (_) => Utils.getMath("\\lambda = 0.7^{" + this.lambda.upgrade.level + "}"),
                info: (amount) => Utils.getMathTo("\\lambda = " + this.getLambda(this.lambda.upgrade.level), "\\lambda = " + this.getLambda(this.lambda.upgrade.level + amount)),
                costModel: new ExponentialCost(1e2, Math.log2(1e3)),
                maxLevel: 10,
                laplaceUpgrade: true    
            }

            this.timeMachine = {
                internalId: 7,
                description: (_) => Utils.getMath("\\text{???}"),
                info: (_) => Utils.getMath("\\text{???}"),
                maxLevel: 1,
                costModel: new ExponentialCost(1e7, 1),
                laplaceUpgrade: true
            }

            this.upgrades = [this.c1, this.c2, this.n, this.c1s, this.c2s, this.lambda, this.timeMachine];
            for (var upgrade of this.upgrades) {
                let temp = upgradeFactory(this.systemId, upgrade, this);
                // this creates a 'pointer' to the real upgrade within the object instance
                upgrade.upgrade = temp;
            }
        }
        
        getC1(level) { return Utils.getStepwisePowerSum(level, 2, 10, 0); }
        getC2(level) { return BigNumber.from(1.8).pow(level); }
        getN(level) { return 2 * level + 1; }
        getNFactorial(value) { return (2 * BigNumber.PI * value).pow(0.5) * (BigNumber.from(value) / BigNumber.E).pow(value) * (
            // Stirling series to approximate factorial
              1 + 1 / (12 * value) + 1 / (288 * value ** 2) - 139 / (51840 * value ** 3) - 571 / (2488320 * value ** 4) )};

        getC1S(level) { return Utils.getStepwisePowerSum(level, 2, 10, 0); }
        getC2S(level) { return BigNumber.TWO.pow(level); }
        getLambda(level) { return BigNumber.from(0.7).pow(level); }
        getQS() { return this.getNFactorial(this.getN(this.n.upgrade.level)) / (this.getLambda(this.lambda.upgrade.level).pow
        (this.getN(this.n.upgrade.level) + 1)) }

        tick(elapsedTime, _) {
            let dt = elapsedTime;
            if (laplaceActive){
                if (this.timeMachine.upgrade.level > 0) this.t = (this.t - dt).max(-1000);
                this.laplaceCurrency += this.getC1S(this.c1s.upgrade.level) * this.getC2S(this.c2s.upgrade.level) * this.getQS() * dt;
            }
            else{
                this.t = (this.t + dt).min(3600);
                this.q = ((this.t.sign) ** (this.getN(this.n.upgrade.level)) 
                * this.t.abs().pow(this.getN(this.n.upgrade.level)) * 
                BigNumber.E.pow(this.getLambda(this.lambda.upgrade.level) * this.t)).max(BigNumber.from(-1e18));
                this.currency += this.getC1(this.c1.upgrade.level) * this.getC2(this.c2.upgrade.level) * (BigNumber.ONE - this.q).max(BigNumber.ZERO) * dt;
                this.currency = this.currency.max(BigNumber.ZERO);
            }

            if (this.currency > this.maxRho){
                this.maxRho = this.currency
            }
        }

        unlockCondition() {
            return systems[0].t >= BigNumber.from(1e20);
        }

        unlockConditionLatex() {
            return `t \\geq 10^{20}`;
        }

        rewardsList() {
            return [
                `Add an exponent to $\\dot{t}$.`
            ];
        }

        isCleared(){
            return this.maxRho >= this.goal;
        }

        primaryEquation() {
            theory.primaryEquationHeight = 82;
            let result = "\\begin{matrix}";
            if (!laplaceActive) {
                result += "\\dot{\\rho} = c_{1} c_{2} (1 - q_t) \\\\";
                result += "q_t = t^{n} e^{\\lambda t}";
            }
            else {
                result += "\\dot{\\Lambda} = c_{1s} c_{2s} q_s";
                result += "\\\\ q_s = \\frac{n!}{(s - \\lambda)^{n+1}}";
            }
            result += "\\end{matrix}"
            return result;
        }

        secondaryEquation() {
            theory.secondaryEquationHeight = 100;
            theory.secondaryEquationScale = 1.4;
            if (laplaceActive) {
                // Equation while under Laplace transform
                let result = "\\begin{matrix}"
                result += "s = 2 \\lambda";
                if (this.timeMachine.upgrade.level > 0) result += "\\\\ \\dot{t} = -1"
                result += "\\end{matrix}"
                return result
            }
            else {
                // Default case
                let result = "\\begin{matrix}"
                result += "\\rho_{\\max} = " + this.maxRho.toString()
                result += "\\end{matrix}"
                return result;
            }
        }

        tertiaryEquation() {
            let result = "t = " + this.t.toString();
            if(laplaceActive){
                result += ", \\ q_s = " + this.getQS().toString();
            }
            else{
                result += ", \\ q_t = " + this.q.toString();
            }
            return result;
        }

        getInternalState() {
            return JSON.stringify({
                t: `${this.t.toBase64String()}`,
                q: `${this.q.toBase64String()}`,
                isUnlocked: `${this.isUnlocked}`,
                currency: `${this.currency.toBase64String()}`,
                laplaceCurrency: `${this.laplaceCurrency.toBase64String()}`,
                maxRho: `${this.maxRho.toBase64String()}`
            })
        }

        setInternalState(state) {
            let values = JSON.parse(state);
            if(values.t) { this.t = parseBigNumBSF(values.t); }
            if(values.q) { this.q = parseBigNumBSF(values.q); }
            if(values.isUnlocked) { this.isUnlocked = values.isUnlocked == "true"; }
            if(values.currency) this.currency = parseBigNumBSF(values.currency);
            if(values.laplaceCurrency) this.laplaceCurrency = parseBigNumBSF(values.laplaceCurrency);
            if(values.maxRho) this.maxRho = parseBigNumBSF(values.maxRho);
        }

        processPublish(){
            resetUpgrades(this.upgrades);
            this.t = BigNumber.FIVE;
            this.currency = BigNumber.ZERO;
            this.laplaceCurrency = BigNumber.ZERO;
        }
    }

    class ChallengeThree extends System{
        constructor(){
            super();
            this.systemId = 3;
            this.name = "Differential Equations";
            this.t = 0;
            this.q = BigNumber.ZERO;
            this.isUnlocked = false;
            this.currency = BigNumber.ZERO;
            this.laplaceCurrency = BigNumber.ZERO;
            this.maxRho = BigNumber.TEN.pow(0);
            this.goal = BigNumber.from(1e18);

            this.omegaT = {
                internalId: 1,
                description: (_) => Utils.getMath("\\omega_{t} = 6^{" + this.omegaT.upgrade.level + "}"),
                info: (amount) => Utils.getMathTo("\\omega_{t} = " + this.getOmegaT(this.omegaT.upgrade.level), "\\omega_{t} = " + this.getOmegaT(this.omegaT.upgrade.level + amount)),
                // Cost growth 8 > effect growth 6: at growth 6 the next level
                // always cost ~10/omega_s seconds of production, a self-feeding
                // loop to rho e10000 in minutes (playtester, 2026-12-17).
                // Growth must also beat the omega_s loop threshold ~7.7.
                costModel: new ExponentialCost(1e1, Math.log2(8)),
                laplaceUpgrade: false,
            }

            this.omegaS = {
                internalId: 2,
                description: (_) => Utils.getMath("\\omega_{s} = " + this.getOmegaS(this.omegaS.upgrade.level)),
                info: (amount) => Utils.getMathTo("\\omega_{s} = " + this.getOmegaS(this.omegaS.upgrade.level), "\\omega_{s} = " + this.getOmegaS(this.omegaS.upgrade.level + amount)),
                costModel: new ExponentialCost(1e1, Math.log2(6)),
                laplaceUpgrade: true,
            }
            this.c = {
                internalId: 3,
                description: (_) => Utils.getMath("c = e^{" + (this.c.upgrade.level + 1) + "}"),
                info: (amount) => Utils.getMathTo("c = " + this.getC(this.c.upgrade.level), "c = " + this.getC(this.c.upgrade.level + amount)),
                costModel: new ExponentialCost(1e5, Math.log2(1e4)),
                laplaceUpgrade: false
            }
            this.c1s = {
                internalId: 4,
                description: (_) => Utils.getMath("c_{1s} = " + this.getC1S(this.c1s.upgrade.level)),
                info: (amount) => Utils.getMathTo("c_{1s} = " + this.getC1S(this.c1s.upgrade.level), "c_{1s} = " + this.getC1S(this.c1s.upgrade.level + amount)),
                costModel: new ExponentialCost(1000, Math.log2(1.2)),
                laplaceUpgrade: true,
                refundable: true,
            }

            this.c2s = {
                internalId: 5,
                description: (_) => Utils.getMath("c_{2s} = " + this.getC2S(this.c2s.upgrade.level)),
                info: (amount) => Utils.getMathTo("c_{2s} = " + this.getC2S(this.c2s.upgrade.level), "c_{2s} = " + this.getC2S(this.c2s.upgrade.level + amount)),
                costModel: new ExponentialCost(1000, Math.log2(1.2)),
                laplaceUpgrade: true,
                refundable: true
            }

            this.resetT = theory.createSingularUpgrade(this.systemId * 100 + 8, laplaceCurrency,
                new FreeCost())
            {
                this.resetT.description = Utils.getMath("t \\leftarrow 0");
                this.resetT.info = Utils.getMath("t \\leftarrow 0");
                this.resetT.maxLevel = 4;
                this.resetT.boughtOrRefunded = (_) => {
                     this.t = 0;
                     this.q = BigNumber.ZERO;
                }

            }
            this.resetC1SandC2S = theory.createSingularUpgrade(this.systemId * 100 + 9, currency, new FreeCost())
            {
                this.resetC1SandC2S.description = Utils.getMath("\\text{Reset }c_{1s}\\text{ and }c_{2s}");
                this.resetC1SandC2S.info = Utils.getMath("\\text{Reset }c_{1s}\\text{ and }c_{2s}");
                this.resetC1SandC2S.boughtOrRefunded = (_) => {
                     this.c1s.upgrade.refund(this.c1s.upgrade.level);
                     this.c2s.upgrade.refund(this.c2s.upgrade.level);
                }

            }

            this.upgrades = [this.omegaT, this.omegaS, this.c, this.c1s, this.c2s];
            for (var upgrade of this.upgrades) {
                let temp = upgradeFactory(this.systemId, upgrade, this);
                // this creates a 'pointer' to the real upgrade within the object instance
                upgrade.upgrade = temp;
            }
        }
        
        getOmegaT(level) { return BigNumber.from(6).pow(level); }
        getOmegaS(level) { return BigNumber.SEVEN.pow(0.1 * level); }
        getC(level) { return BigNumber.E.pow(level + 1); }
        getC1S(level) { return BigNumber.from(level) + 1; }
        getC2S(level) { return BigNumber.from(level) + 1; }
        getS() { return this.t > 0? BigNumber.from(1 / this.t) : BigNumber.TEN.pow(308); }
        getQS() { 
            let s = this.getS();
            return this.calculateFactor() * s.pow(-2);
        }   
        calculateFactor() { return (this.getC(this.c.upgrade.level) - this.getLambda()).abs().pow(2); }
        getLambda() { return this.getC1S(this.c1s.upgrade.level) / this.getC2S(this.c2s.upgrade.level); }

        tick(elapsedTime, _) {
            let dt = elapsedTime;
            if (laplaceActive){
               this.laplaceCurrency += this.getOmegaT(this.omegaT.upgrade.level) * this.getOmegaS(this.omegaS.upgrade.level) * this.getQS() * dt;
            }
            else{
                this.t += dt;
                this.q = (this.q + this.calculateFactor() * dt).min(BigNumber.from(50));
                this.currency += this.getOmegaT(this.omegaT.upgrade.level) * this.getOmegaS(this.omegaS.upgrade.level) * BigNumber.PI.pow(-1 * this.q) * dt
            }

            if (this.currency > this.maxRho){
                this.maxRho = this.currency
            }
        }

        unlockCondition() {
            return systems[0].currency >= BigNumber.TEN.pow(1385);
        }

        unlockConditionLatex() {
            return `\\rho \\geq 10^{1385}`;
        }

        rewardsList() {
            return [
                `Unlock the terms: $\\Omega$, $\\omega_{t}$, $\\omega_{s}$.`
            ];
        }

        isCleared(){
            return this.maxRho >= this.goal;
        }

        primaryEquation() {
            theory.primaryEquationHeight = 82;
            let result = "\\begin{matrix}";
            if (!laplaceActive) {
                result += "\\dot{\\rho} = \\omega_{t} \\omega_{s} \\pi^{-q_t} \\\\";
                result += "\\dot{q}_t = (c - \\lambda)^{2}";
            }
            else {
                result += "\\dot{\\Lambda} = \\omega_{t} \\omega_{s} q_s";
                result += "\\\\ s q_s = \\frac{(c - \\lambda)^{2}}{s}";
            }
            result += "\\end{matrix}"
            return result;
        }

        secondaryEquation() {
            theory.secondaryEquationHeight = 100;
            theory.secondaryEquationScale = 1.4;
            if (laplaceActive) {
                // Equation while under Laplace transform
                let result = "\\begin{matrix}"
                result += "s = \\frac{1}{t}"
                result += ", \\ \\lambda = \\frac{c_{1s}}{c_{2s}}"
                result += "\\end{matrix}"
                return result
            }
            else {
                // Default case
                let result = "\\begin{matrix}"
                result += "\\rho_{\\max} = " + this.maxRho.toString()
                result += "\\end{matrix}"
                return result;
            }
        }

        tertiaryEquation() {
            let result = "t = " + this.t.toFixed(2);
            if(laplaceActive){
                result += ", \\ s = " + this.getS().toString() + ", \\ q_s = " + this.getQS().toString() + ", \\ (c - \\lambda)^{2} = " + this.calculateFactor().toNumber().toFixed(8);
            }
            else{
                result += ", \\ q_t = " + this.q.toString() + ", \\ c = " + this.getC(this.c.upgrade.level).toNumber().toFixed(3) + ", \\ \\lambda = " + this.getLambda().toNumber().toFixed(3) + ", \\ (c - \\lambda)^{2} = " + this.calculateFactor().toNumber().toFixed(4);
            }
            return result;
        }

        getInternalState() {
            return JSON.stringify({
                t: `${this.t}`,
                q: `${this.q.toBase64String()}`,
                isUnlocked: `${this.isUnlocked}`,
                currency: `${this.currency.toBase64String()}`,
                laplaceCurrency: `${this.laplaceCurrency.toBase64String()}`,
                maxRho: `${this.maxRho.toBase64String()}`
            })
        }

        setInternalState(state) {
            let values = JSON.parse(state);
            if(values.t) { this.t = parseFloat(values.t); }
            if(values.q) { this.q = parseBigNumBSF(values.q); }
            if(values.isUnlocked) { this.isUnlocked = values.isUnlocked == "true"; }
            if(values.currency) this.currency = parseBigNumBSF(values.currency);
            if(values.laplaceCurrency) this.laplaceCurrency = parseBigNumBSF(values.laplaceCurrency);
            if(values.maxRho) this.maxRho = parseBigNumBSF(values.maxRho);
        }

        processPublish(){
            resetUpgrades(this.upgrades);
            this.resetT.level = 0;
            this.resetC1SandC2S.level = 0;
            this.t = 0;
            this.q = BigNumber.ZERO;
            this.currency = BigNumber.ZERO;
            this.laplaceCurrency = BigNumber.ZERO;
        }
    }

    class ChallengeFour extends System{
        constructor(){
            super();
            this.systemId = 4;
            this.name = "Unit Step Functions";
            this.t = 30;
            this.q = BigNumber.ZERO;
            this.isUnlocked = false;
            this.currency = BigNumber.ZERO;
            this.laplaceCurrency = BigNumber.ZERO;
            this.maxRho = BigNumber.TEN.pow(0);
            this.goal = BigNumber.from(1e20);

            this.c1 = {
                internalId: 1,
                description: (_) => Utils.getMath("c_{1} = 2^{" + this.c1.upgrade.level + "}"),
                info: (amount) => Utils.getMathTo("c_{1} = " + this.getC1(this.c1.upgrade.level), "c_{1} = " + this.getC1(this.c1.upgrade.level + amount)),
                costModel: new SuperExponentialCost(3e1, 8, 1.25).parseCustomCost(),
                laplaceUpgrade: false,
                isSuperExponentialCost: true,
            }

            this.c2 = {
                internalId: 2,
                description: (_) => Utils.getMath("c_{2} = 3^{" + this.c2.upgrade.level + "}"),
                info: (amount) => Utils.getMathTo("c_{2} = " + this.getC2(this.c2.upgrade.level), "c_{2} = " + this.getC2(this.c2.upgrade.level + amount)),
                costModel: new SuperExponentialCost(100, 12, 1.25).parseCustomCost(),
                laplaceUpgrade: false,
                isSuperExponentialCost: true
            }
            this.c3 = {
                internalId: 3,
                description: (_) => Utils.getMath("c_{3} = 2^{" + 0.1 * this.c3.upgrade.level + "}"),
                info: (amount) => Utils.getMathTo("c_{3} = " + this.getC3(this.c3.upgrade.level), "c_{3} = " + this.getC3(this.c3.upgrade.level + amount)),
                costModel: new ExponentialCost(50, Math.log2(1.8)),
                laplaceUpgrade: false
            }
            this.c1s = {
                internalId: 4,
                description: (_) => Utils.getMath("c_{1s} = 2^{" + 0.1 * this.c1s.upgrade.level + "}"),
                info: (amount) => Utils.getMathTo("c_{1s} = " + this.getC1S(this.c1s.upgrade.level), "c_{1s} = " + this.getC1S(this.c1s.upgrade.level + amount)),
                costModel: new ExponentialCost(50, Math.log2(1.8)),
                laplaceUpgrade: true
            }

            this.c2s = {
                internalId: 5,
                description: (_) => Utils.getMath("c_{2s} = 3^{" + 0.1 * this.c2s.upgrade.level + "}"),
                info: (amount) => Utils.getMathTo("c_{2s} = " + this.getC2S(this.c2s.upgrade.level), "c_{2s} = " + this.getC2S(this.c2s.upgrade.level + amount)),
                costModel: new FirstFreeCost(new ExponentialCost(11, Math.log2(3))),
                laplaceUpgrade: true    
            }

            this.c3s = {
                internalId: 6,
                description: (_) => Utils.getMath("c_{3s} = 2^{" + this.c3s.upgrade.level + "}"),
                info: (amount) => Utils.getMathTo("c_{3s} = " + this.getC3S(this.c3s.upgrade.level), "c_{3s} = " + this.getC3S(this.c3s.upgrade.level + amount)),
                costModel: new ExponentialCost(100, Math.log2(6.25)),
                laplaceUpgrade: true    
            }

            this.lambda = {
                internalId: 7,
                description: (_) => Utils.getMath("\\lambda = " + this.getLambda(this.lambda.upgrade.level).toFixed(2)),
                info: (amount) => Utils.getMathTo("\\lambda = " + this.getLambda(this.lambda.upgrade.level).toFixed(2), "\\lambda = " + this.getLambda(this.lambda.upgrade.level + amount).toFixed(2)),
                costModel: new ExponentialCost(1e2, Math.log2(40)),
                laplaceUpgrade: true
            }

            this.resetT = theory.createSingularUpgrade(this.systemId * 100 + 8, currency, new FreeCost())
            {
                this.resetT.description = Utils.getMath("t \\leftarrow 30");
                this.resetT.info = Utils.getMath("t \\leftarrow 30");
                this.resetT.maxLevel = 6;
                this.resetT.boughtOrRefunded = (_) => this.t = 30;

            }
            this.upgrades = [this.c1, this.c2, this.c3, this.c1s, this.c2s, this.c3s, this.lambda];
            for (var upgrade of this.upgrades) {
                let temp = upgradeFactory(this.systemId, upgrade, this);
                // this creates a 'pointer' to the real upgrade within the object instance
                upgrade.upgrade = temp;
            }
        }
        
        getC1(level) { return BigNumber.TWO.pow(level); }
        getC2(level) { return BigNumber.THREE.pow(level); }
        getC3(level) { return BigNumber.TWO.pow(level * 0.1); }
        getC1S(level) { return BigNumber.TWO.pow(level * 0.1); }
        getC2S(level) { return BigNumber.THREE.pow(level * 0.1); }
        getC3S(level) { return BigNumber.TWO.pow(level); }
        getQS() {
            let s = BigNumber.from(1/Math.max(this.t, 1e-9))
            return this.getC3S(this.c3s.upgrade.level) / s * BigNumber.E.pow(-1 * this.getLambda(this.lambda.upgrade.level) * s)
        }   
        getLambda(level) { return 25 * 0.9 ** level; }

        tick(elapsedTime, _) {
            let dt = elapsedTime;
            if (laplaceActive){
               this.laplaceCurrency += this.getC1(this.c1.upgrade.level) * this.getC2(this.c2.upgrade.level) * 
               this.getC1S(this.c1s.upgrade.level) * this.getC2S(this.c2s.upgrade.level) * this.getQS() * dt;
            }
            else{
                this.t -= dt;
                this.t = Math.max(this.t, this.getLambda(this.lambda.upgrade.level));
                this.q = (this.t > this.getLambda(this.lambda.upgrade.level))? this.getC3S(this.c3s.upgrade.level) * this.getC3(this.c3.upgrade.level) : BigNumber.ZERO; 
                BigNumber.E.pow(this.getLambda(this.c3s.upgrade.level) * this.t);
                this.currency += this.getC1(this.c1.upgrade.level) * this.getC2(this.c2.upgrade.level) * (this.q) * dt
            }

            if (this.currency > this.maxRho){
                this.maxRho = this.currency
            }
        }

        unlockCondition() {
            return systems[0].currency >= BigNumber.TEN.pow(2400);
        }

        unlockConditionLatex() {
            return `\\rho \\geq 10^{2400}`;
        }

        rewardsList() {
            return [
                `Increases the $\\Omega$ exponent (t-domain only).`,
                `$\\Omega \\rightarrow \\Omega^{1 + \\log_{10}(1+t)/450}$.`,
            ];
        }

        isCleared(){
            return this.maxRho >= this.goal;
        }

        primaryEquation() {
            theory.primaryEquationHeight = 82;
            let result = "\\begin{matrix}";
            if (!laplaceActive) {
                result += "\\dot{\\rho} = c_{1} c_{2} q_t \\\\";
                result += "q_t = u(t - \\lambda) c_{3s} c_{3}";
            }
            else {
                result += "\\dot{\\Lambda} = c_{1} c_{2} c_{1s} c_{2s} q_s";
                result += "\\\\ q_s = \\frac{c_{3s}}{s}e^{-\\lambda s}";
            }
            result += "\\end{matrix}"
            return result;
        }

        secondaryEquation() {
            theory.secondaryEquationHeight = 100;
            theory.secondaryEquationScale = 1.4;
            if (laplaceActive) {
                // Equation while under Laplace transform
                let result = "\\begin{matrix}"
                result += "s = \\frac{1}{t}"
                result += "\\end{matrix}"
                return result
            }
            else {
                // Default case
                let result = "\\begin{matrix}"
                result += "\\rho_{\\max} = " + this.maxRho.toString()
                result += "\\end{matrix}"
                return result;
            }
        }

        tertiaryEquation() {
            let result = "t = " + this.t.toFixed(2);
            if(laplaceActive){
                result += ", \\ q_s = " + this.getQS().toString();
            }
            else{
                result += ", \\ q_t = " + this.q.toString();
            }
            return result;
        }

        getInternalState() {
            return JSON.stringify({
                t: `${this.t}`,
                q: `${this.q.toBase64String()}`,
                isUnlocked: `${this.isUnlocked}`,
                currency: `${this.currency.toBase64String()}`,
                laplaceCurrency: `${this.laplaceCurrency.toBase64String()}`,
                maxRho: `${this.maxRho.toBase64String()}`
            })
        }

        setInternalState(state) {
            let values = JSON.parse(state);
            if(values.t) { this.t = parseFloat(values.t); }
            if(values.q) { this.q = parseBigNumBSF(values.q); }
            if(values.isUnlocked) { this.isUnlocked = values.isUnlocked == "true"; }
            if(values.currency) this.currency = parseBigNumBSF(values.currency);
            if(values.laplaceCurrency) this.laplaceCurrency = parseBigNumBSF(values.laplaceCurrency);
            if(values.maxRho) this.maxRho = parseBigNumBSF(values.maxRho);
        }

        processPublish(){
            resetUpgrades(this.upgrades);
            this.resetT.level = 0;
            this.t = 30;
            this.currency = BigNumber.ZERO;
            this.laplaceCurrency = BigNumber.ZERO;
        }
    }

    class ChallengeFive extends System{
        constructor(){
            super();
            this.systemId = 5;
            this.name = "Convolution";
            this.t = 0;
            this.q = BigNumber.ZERO;
            this.isUnlocked = false;
            this.currency = BigNumber.ZERO;
            this.laplaceCurrency = BigNumber.ZERO;
            this.maxRho = BigNumber.TEN.pow(0);
            this.updateGoal();

            this.c1 = {
                internalId: 1,
                description: (_) => Utils.getMath("c_{1} = " + this.getC1(this.c1.upgrade.level)),
                info: (amount) => Utils.getMathTo("c_{1} = " + this.getC1(this.c1.upgrade.level), "c_{1} = " + this.getC1(this.c1.upgrade.level + amount)),
                costModel: new ExponentialCost(10, Math.log2(1.8)),
                laplaceUpgrade: false,
            }

            this.c2 = {
                internalId: 2,
                description: (_) => Utils.getMath("c_{2} = 1.8^{" + this.c2.upgrade.level + "}"),
                info: (amount) => Utils.getMathTo("c_{2} = " + this.getC2(this.c2.upgrade.level), "c_{2} = " + this.getC2(this.c2.upgrade.level + amount)),
                costModel: new ExponentialCost(750, Math.log2(9)),
                laplaceUpgrade: false
            }

            this.c3 = {
                internalId: 3,
                description: (_) => Utils.getMath("c_{3} = 2^{" + this.c3.upgrade.level + "}"),
                info: (amount) => Utils.getMathTo("c_{3} = " + this.getC3(this.c3.upgrade.level), "c_{3} = " + this.getC3(this.c3.upgrade.level + amount)),
                costModel: new ExponentialCost(100, Math.log2(15)),
                laplaceUpgrade: false
            }

            this.c1s = {
                internalId: 4,
                description: (_) => Utils.getMath("c_{1s} = e^{" + 0.5 * this.c1s.upgrade.level + "}"),
                info: (amount) => Utils.getMathTo("c_{1s} = " + this.getC1S(this.c1s.upgrade.level), "c_{1s} = " + this.getC1S(this.c1s.upgrade.level + amount)),
                costModel: new ExponentialCost(25, Math.log2(3)),
                laplaceUpgrade: true
            }

            this.c2s = {
                internalId: 5,
                description: (_) => Utils.getMath("c_{2s} = " + this.getC2S(this.c2s.upgrade.level)),
                info: (amount) => Utils.getMathTo("c_{2s} = " + this.getC2S(this.c2s.upgrade.level), "c_{2s} = " + this.getC2S(this.c2s.upgrade.level + amount)),
                costModel: new FirstFreeCost(new ExponentialCost(250, Math.log2(3))),
                laplaceUpgrade: true
            }

            this.lambda = {
                internalId: 6,
                description: (_) => Utils.getMath("\\lambda = 3^{" + this.lambda.upgrade.level + "}"),
                info: (amount) => Utils.getMathTo("\\lambda = " + this.getLambda(this.lambda.upgrade.level), "\\lambda = " + this.getLambda(this.lambda.upgrade.level + amount)),
                costModel: new ExponentialCost(25, Math.log2(4)),
                laplaceUpgrade: true
            }

            this.sUpgrade = {
                internalId: 7,
                description: (_) => Utils.getMath("s = 2 \\cdot 0.9^{" + this.sUpgrade.upgrade.level + "}"),
                info: (amount) => Utils.getMathTo("s = " + this.getS(this.sUpgrade.upgrade.level), "s = " + this.getS(this.sUpgrade.upgrade.level + amount)),
                costModel: new ExponentialCost(1000, Math.log2(50)),
                laplaceUpgrade: false
            }

            this.upgrades = [this.c1, this.c2, this.c3, this.c1s, this.c2s, this.lambda, this.sUpgrade];
            for (var upgrade of this.upgrades) {
                let temp = upgradeFactory(this.systemId, upgrade, this);
                // this creates a 'pointer' to the real upgrade within the object instance
                upgrade.upgrade = temp;
            }
        }

        // Repeatable: each completion decreases the banked alpha
        // by 0.1 (minimum -1), which makes q_t grow slower. Goal
        // for layer L is e(25 + 5(L - 1)), plus 5 OoM on layers
        // 7-10 (Candidate 2), so layer 10's goal is e75.
        updateGoal() {
            let completions = getConvolutionCompletions();
            this.goal = BigNumber.TEN.pow(25 + 5 * completions + (completions >= 6 ? 5 : 0));
        }

        unlockRhoDex() {
            return [3400, 3700, 4000, 4400, 4800, 5200, 5600, 6400, 7000, 7600][Math.min(getConvolutionCompletions(), 9)];
        }

        getC1(level) { return Utils.getStepwisePowerSum(level, 2, 10, 1); }
        getC2(level) { return BigNumber.from(1.8).pow(level); }
        getC3(level) { return BigNumber.TWO.pow(level); }
        getC1S(level) { return BigNumber.E.pow(level * 0.5); }
        getC2S(level) { return Utils.getStepwisePowerSum(level, 2, 10, 0); }
        // f(t) = t, L{g_alpha} = 1/s^alpha, so L{(f * g_alpha)} = 1/s^(alpha+2)
        // and q_t = (f * g_alpha)(t) = t^(alpha+1) / Gamma(alpha+2).
        // alpha is the banked value: 0 on the first run (q_t = t, the
        // original growth), decreasing to -1 (q_t = 1, no growth).
        getAlpha() { return convolutionAlpha; }
        getQT() {
            if (this.t <= 0) return BigNumber.ZERO;
            return BigNumber.from(Math.pow(this.t, this.getAlpha() + 0.8)
                / gamma(this.getAlpha() + 1.8));
        }
        // q_s = 1/s^(alpha+2) evaluated at s = 2
        getLambda(level) { return Math.pow(3, level); }
        getS(level) { return 2 * Math.pow(0.9, level); }
        getQS() { return BigNumber.from(Math.pow(this.getS(this.sUpgrade.upgrade.level), -(this.getAlpha() + 1.8))); }

        tick(elapsedTime, _) {
            let dt = elapsedTime;
            if (laplaceActive){
                this.laplaceCurrency += this.getC1S(this.c1s.upgrade.level)
                * this.getC2S(this.c2s.upgrade.level).pow(2) * this.getQS() * 30 * dt;
            }
            else{
                this.t += dt;
                this.q = this.getQT();
                this.currency += this.getC1(this.c1.upgrade.level)
                * this.getC2(this.c2.upgrade.level) * this.getC3(this.c3.upgrade.level) * this.q
                * this.getLambda(this.lambda.upgrade.level)
                * (theory.publicationMultiplier / BigNumber.TEN.pow(559)).pow(0.022) * dt;
            }

            if (this.currency > this.maxRho){
                this.maxRho = this.currency
            }
        }

        unlockCondition() {
            return systems[0].currency >= BigNumber.TEN.pow(this.unlockRhoDex());
        }

        unlockConditionLatex() {
            return `\\rho \\geq 10^{${this.unlockRhoDex()}}`;
        }

        rewardsList() {
            let rewards = [
                `Completions: ${getConvolutionCompletions()}/10. Each completion decreases $\\alpha$ by 0.1 (minimum -1), making $q_t$ grow slower.`,
                `Current $\\alpha$ = ${convolutionAlpha.toFixed(1)}: $\\Lambda$ production is multiplied by $2^{${getConvolutionCompletions()}}$.`,
            ];
            if (convolutionAlpha > -1) {
                rewards.push((getConvolutionCompletions() == 9 ? `Tenth completion also raises the resonance cap upgrade limit by 3 levels. ` : ``) + `Next completion: $\\alpha$ = ${(convolutionAlpha - 0.1).toFixed(1)}, doubling the $\\Lambda$ multiplier` + (isChallengeCleared[5] ? ` and raising the resonance floor to $${Math.round((getConvolutionCompletions() < 6 ? 15 * (getConvolutionCompletions() + 1) : 90 + 2.5 * (getConvolutionCompletions() - 5)) * 10) / 10}\\%$ of $R_{\\max}$` : ``) + `.`);
            }
            return rewards;
        }

        isCleared(){
            return this.maxRho >= this.goal;
        }

        primaryEquation() {
            theory.primaryEquationHeight = 82;
            let result = "\\begin{matrix}";
            if (!laplaceActive) {
                result += "\\dot{\\rho} = c_{1} c_{2} c_{3} \\lambda q_t" + " (\\Pi/10^{559})^{0.022}" + " \\\\";
                result += "q_t = (f \\ast g_{\\alpha})(t) = \\frac{t^{\\alpha + 0.8}}{\\Gamma(\\alpha + 1.8)}";
            }
            else {
                result += "\\dot{\\Lambda} = 30 c_{1s} c_{2s}^{2} q_s";
                result += "\\\\ q_s = f(s) g_{\\alpha}(s)";
            }
            result += "\\end{matrix}"
            return result;
        }

        secondaryEquation() {
            theory.secondaryEquationHeight = 100;
            theory.secondaryEquationScale = 1.4;
            let result = "\\begin{matrix}"
            if (laplaceActive) {
                result += "s = " + this.getS(this.sUpgrade.upgrade.level).toPrecision(3) + ", \\ \\alpha = " + this.getAlpha().toFixed(1);
                result += "\\\\ f(s) = \\frac{1}{s^{1.8}}, \\ g_{\\alpha}(s) = \\frac{1}{s^{\\alpha}}";
            }
            else {
                result += "\\alpha = " + this.getAlpha().toFixed(1)
                + ", \\ q_t \\propto t^{" + (this.getAlpha() + 0.8).toFixed(1) + "}";
                result += "\\\\ \\rho_{\\max} = " + this.maxRho.toString()
                + " / " + this.goal.toString();
            }
            result += "\\end{matrix}"
            return result;
        }

        tertiaryEquation() {
            let result = "t = " + this.t.toFixed(2);
            if(laplaceActive){
                result += ", \\ q_s = " + this.getQS().toString();
            }
            else{
                result += ", \\ q_t = " + this.q.toString();
            }
            return result;
        }

        getInternalState() {
            return JSON.stringify({
                t: `${this.t}`,
                q: `${this.q.toBase64String()}`,
                isUnlocked: `${this.isUnlocked}`,
                currency: `${this.currency.toBase64String()}`,
                laplaceCurrency: `${this.laplaceCurrency.toBase64String()}`,
                maxRho: `${this.maxRho.toBase64String()}`
            })
        }

        setInternalState(state) {
            let values = JSON.parse(state);
            if(values.t) { this.t = parseFloat(values.t); }
            if(values.q) { this.q = parseBigNumBSF(values.q); }
            if(values.isUnlocked) { this.isUnlocked = values.isUnlocked == "true"; }
            if(values.currency) this.currency = parseBigNumBSF(values.currency);
            if(values.laplaceCurrency) this.laplaceCurrency = parseBigNumBSF(values.laplaceCurrency);
            if(values.maxRho) this.maxRho = parseBigNumBSF(values.maxRho);
            this.updateGoal();
        }

        processPublish(){
            resetUpgrades(this.upgrades);
            this.t = 0;
            this.q = BigNumber.ZERO;
            this.currency = BigNumber.ZERO;
            this.laplaceCurrency = BigNumber.ZERO;
            this.maxRho = BigNumber.TEN.pow(0);
            this.updateGoal();
        }
    }


    class ChallengeSix extends System{
        constructor(){
            super();
            this.systemId = 6;
            this.name = "Dirac Delta";
            this.phase = Math.PI;
            this.amplitude = 0;
            this.impulses = 0;
            this.isUnlocked = false;
            this.currency = BigNumber.ZERO;
            this.laplaceCurrency = BigNumber.ZERO;
            this.maxRho = BigNumber.TEN.pow(0);
            this.goal = BigNumber.TEN.pow(25);
            this.fireButton = uiPrimaryButton("Fire Impulse", () => this.fireImpulse());
            this.menu = ui.createPopup({
                isPeekable: true,
                title: "Dirac Delta",
                content: uiMenuStack([
                    uiHeading("Dirac Delta"),
                    uiCard([
                        ui.createLatexLabel({
                            text: () => Utils.getMath("\\theta = " + this.phase.toFixed(2)
                                + ", \\ R = " + this.amplitude.toFixed(1)
                                + ", \\ \\omega = " + this.getOmega().toFixed(2))
                        }),
                        this.fireButton,
                        ui.createLatexLabel({ text: "Fire impulses in phase ($\\theta$ near 0, $\\cos\\theta$ near 1) to build amplitude $R$. Each impulse grants $\\Delta\\rho = c_{1}c_{2}e^{R}$." }),
                        ui.createLatexLabel({ text: "R decays at rate $\\gamma$ and is capped at $R_{\\max}$. Firing out of phase ($\\cos\\theta < 0$) reduces $R$, and firing resets $\\theta$ to $\\pi$, so the next peak is $\\pi/\\omega$ seconds later." }),
                        ui.createLatexLabel({ text: () => "Decay: $R(t) = R_0 e^{-\\gamma t}$ with $\\gamma = 0.18 \\cdot 0.9^{\\text{level}}$ (currently " + this.getGamma().toFixed(3) + "/s). $R$ halves every $\\ln 2/\\gamma$ seconds (currently " + (Math.LN2 / this.getGamma()).toFixed(1) + "s), so between rhythm presses ($\\pi$ s apart) it keeps a factor $e^{-\\gamma\\pi}$ (currently " + Math.exp(-this.getGamma() * Math.PI).toFixed(2) + "). Each damping level multiplies $\\gamma$ by 0.9." }),
                        ui.createLatexLabel({ text: "In the s-domain, $\\dot{\\Lambda} = 10 \\lambda c_{1s}c_{2s}^{2}$, since $\\mathcal{L}\\{\\lambda \\delta(t)\\} = \\lambda$. Spend $\\Lambda$ on $\\gamma$ and $R_{\\max}$. Firing resets $\\theta$ to $\\pi$: wait for it to swing back to 0." }),
                    ])
                ])
            });

            this.c1 = {
                internalId: 1,
                description: (_) => Utils.getMath("c_{1} = " + this.getC1(this.c1.upgrade.level)),
                info: (amount) => Utils.getMathTo("c_{1} = " + this.getC1(this.c1.upgrade.level), "c_{1} = " + this.getC1(this.c1.upgrade.level + amount)),
                costModel: new ExponentialCost(10, Math.log2(1.8)),
                laplaceUpgrade: false,
            }
            this.c2 = {
                internalId: 2,
                description: (_) => Utils.getMath("c_{2} = 3^{" + this.c2.upgrade.level + "}"),
                info: (amount) => Utils.getMathTo("c_{2} = " + this.getC2(this.c2.upgrade.level), "c_{2} = " + this.getC2(this.c2.upgrade.level + amount)),
                costModel: new ExponentialCost(750, Math.log2(9)),
                laplaceUpgrade: false
            }
            this.c1s = {
                internalId: 3,
                description: (_) => Utils.getMath("c_{1s} = e^{" + 0.5 * this.c1s.upgrade.level + "}"),
                info: (amount) => Utils.getMathTo("c_{1s} = " + this.getC1S(this.c1s.upgrade.level), "c_{1s} = " + this.getC1S(this.c1s.upgrade.level + amount)),
                costModel: new ExponentialCost(100, Math.log2(3)),
                laplaceUpgrade: true
            }
            this.c2s = {
                internalId: 4,
                description: (_) => Utils.getMath("c_{2s} = " + this.getC2S(this.c2s.upgrade.level)),
                info: (amount) => Utils.getMathTo("c_{2s} = " + this.getC2S(this.c2s.upgrade.level), "c_{2s} = " + this.getC2S(this.c2s.upgrade.level + amount)),
                costModel: new FirstFreeCost(new ExponentialCost(1000, Math.log2(3))),
                laplaceUpgrade: true
            }
            this.omega = {
                internalId: 5,
                description: (_) => Utils.getMath("\\omega = 1"),
                info: (_) => Utils.getMath("\\omega = 1"),
                costModel: new ExponentialCost(100, Math.log2(3)),
                laplaceUpgrade: true
            }
            this.damping = {
                internalId: 6,
                description: (_) => Utils.getMath("\\gamma = 0.18 \\cdot 0.9^{" + this.damping.upgrade.level + "}"),
                info: (amount) => Utils.getMathTo("\\gamma = " + this.getGamma(this.damping.upgrade.level).toFixed(4), "\\gamma = " + this.getGamma(this.damping.upgrade.level + amount).toFixed(4)),
                costModel: new ExponentialCost(1000, Math.log2(3)),
                laplaceUpgrade: true
            }

            this.fireUpgrade = theory.createSingularUpgrade(this.systemId * 100 + 8, currency, new FreeCost());
            {
                this.fireUpgrade.description = Utils.getMath("\\text{Fire Impulse}");
                this.fireUpgrade.info = Utils.getMath("\\text{Fire Impulse}");
                this.fireUpgrade.bought = (_) => {
                    this.fireImpulse();
                    this.fireUpgrade.level = 0;
                }
            }

            this.rCap = {
                internalId: 7,
                description: (_) => Utils.getMath("R_{\\max} = 5 + 5 \\cdot " + this.rCap.upgrade.level),
                info: (amount) => Utils.getMathTo("R_{\\max} = " + this.getRCap(this.rCap.upgrade.level), "R_{\\max} = " + this.getRCap(this.rCap.upgrade.level + amount)),
                costModel: new ExponentialCost(1000, Math.log2(10)),
                maxLevel: 5,
                laplaceUpgrade: true
            }

            this.tBoost = {
                internalId: 9,
                description: (_) => Utils.getMath("\\lambda = 2^{" + this.tBoost.upgrade.level + "}"),
                info: (amount) => Utils.getMathTo("\\lambda = " + Math.pow(2, this.tBoost.upgrade.level), "\\lambda = " + Math.pow(2, this.tBoost.upgrade.level + amount)),
                costModel: new ExponentialCost(1000, Math.log2(50)),
                laplaceUpgrade: false
            }

            this.upgrades = [this.c1, this.c2, this.c1s, this.c2s, this.damping, this.rCap, this.tBoost];
            for (var upgrade of this.upgrades) {
                let temp = upgradeFactory(this.systemId, upgrade, this);
                upgrade.upgrade = temp;
            }
        }

        getC1(level) { return Utils.getStepwisePowerSum(level, 2, 10, 1); }
        getC2(level) { return BigNumber.THREE.pow(level); }
        getC1S(level) { return BigNumber.E.pow(level * 0.5); }
        getC2S(level) { return Utils.getStepwisePowerSum(level, 2, 10, 0); }
        getOmega() { return 1; }
        getGamma(level = this.damping && this.damping.upgrade ? this.damping.upgrade.level : 0) { return 0.18 * Math.pow(0.9, level); }
        getRCap(level = this.rCap && this.rCap.upgrade ? this.rCap.upgrade.level : 0) { return Math.min(30, 5 + 5 * level); }

        // Resonance: an impulse fired in phase (theta = 0) adds 2 to the
        // amplitude R; firing off phase adds 2*cos(theta), so a badly
        // timed impulse can damp the oscillator instead. R decays at
        // rate gamma. Each impulse grants c1*c2*e^R rho instantly.
        // There is no passive rho growth: q_t is a train of impulses.
        fireImpulse() {
            if (laplaceActive || activeSystemId != 6) return;
            this.amplitude = Math.max(0, Math.min(this.getRCap(), this.amplitude + 0.13 * this.getRCap() * Math.cos(this.phase)));
            this.impulses += 1;
            this.currency += this.getC1(this.c1.upgrade.level)
                * this.getC2(this.c2.upgrade.level)
                * BigNumber.E.pow(this.amplitude);
            if (this.currency > this.maxRho) this.maxRho = this.currency;
            this.phase = Math.PI; // reset to initial phase: find the rhythm
        }

        tick(elapsedTime, _) {
            let dt = elapsedTime;
            this.phase += this.getOmega() * dt;
            this.amplitude *= Math.exp(-this.getGamma() * dt);
            if (this.phase >= 2 * Math.PI) this.phase %= 2 * Math.PI;
            if (laplaceActive){
                // L{delta(t)} = 1: constant Lambda production.
                this.laplaceCurrency += this.getC1S(this.c1s.upgrade.level) * this.getC2S(this.c2s.upgrade.level).pow(2) * Math.pow(2, this.tBoost.upgrade.level) * 10 * dt;
            }
            else{
            }
            if (this.currency > this.maxRho){
                this.maxRho = this.currency
            }
        }

        unlockCondition() {
            return getConvolutionCompletions() >= 2;
        }

        unlockConditionLatex() {
            return `\\alpha \\leq -0.2`;
        }

        rewardsList() {
            return [
                `Resonance: fire impulses in phase in the main equation to multiply $\\dot{\\rho}$ by $e^{R}$.`
            ];
        }

        isCleared(){
            return this.maxRho >= this.goal;
        }

        primaryEquation() {
            theory.primaryEquationHeight = 82;
            let result = "\\begin{matrix}";
            if (!laplaceActive) {
                result += "q_t = \\lambda \\delta(t) \\\\";
                result += "\\Delta\\rho = c_{1} c_{2} e^{R}";
            }
            else {
                result += "\\dot{\\Lambda} = 10 \\lambda c_{1s} c_{2s}^{2}";
                result += "\\\\ q_s = \\mathcal{L}\\{\\lambda \\delta(t)\\} = \\lambda";
            }
            result += "\\end{matrix}"
            return result;
        }

        secondaryEquation() {
            theory.secondaryEquationHeight = 100;
            theory.secondaryEquationScale = 1.4;
            let result = "\\begin{matrix}"
            result += "\\theta = " + this.phase.toFixed(2)
                + ", \\ R = " + this.amplitude.toFixed(1) + "/" + this.getRCap()
                + ", \\ \\omega = " + this.getOmega().toFixed(2);
            result += "\\\\ \\rho_{\\max} = " + this.maxRho.toString()
                + " / " + this.goal.toString();
            result += "\\end{matrix}"
            return result;
        }

        tertiaryEquation() {
            let c = Math.cos(this.phase);
            let hint = laplaceActive ? "" : (c > 0.9 ? ", \\ \\text{FIRE NOW}" : (c > 0.5 ? ", \\ \\text{nearly in phase}" : (c < -0.5 ? ", \\ \\text{wait - out of phase}" : "")));
            return "\\cos\\theta = " + c.toFixed(2) + hint
                + ", \\ \\text{impulses} = " + this.impulses
                + ", \\ \\gamma = " + this.getGamma().toFixed(4);
        }

        getInternalState() {
            return JSON.stringify({
                phase: `${this.phase}`,
                amplitude: `${this.amplitude}`,
                impulses: `${this.impulses}`,
                isUnlocked: `${this.isUnlocked}`,
                currency: `${this.currency.toBase64String()}`,
                laplaceCurrency: `${this.laplaceCurrency.toBase64String()}`,
                maxRho: `${this.maxRho.toBase64String()}`
            })
        }

        setInternalState(state) {
            let values = JSON.parse(state);
            if(values.phase) { this.phase = parseFloat(values.phase); }
            if(values.amplitude) { this.amplitude = parseFloat(values.amplitude); }
            if(values.impulses) { this.impulses = parseInt(values.impulses); }
            if(values.isUnlocked) { this.isUnlocked = values.isUnlocked == "true"; }
            if(values.currency) this.currency = parseBigNumBSF(values.currency);
            if(values.laplaceCurrency) this.laplaceCurrency = parseBigNumBSF(values.laplaceCurrency);
            if(values.maxRho) this.maxRho = parseBigNumBSF(values.maxRho);
        }

        processPublish(){
            resetUpgrades(this.upgrades);
            this.phase = Math.PI;
            this.amplitude = 0;
            this.impulses = 0;
            this.currency = BigNumber.ZERO;
            this.laplaceCurrency = BigNumber.ZERO;
            this.maxRho = BigNumber.TEN.pow(0);
        }
    }

    class ChallengeSeven extends System{
        constructor(){
            super();
            this.systemId = 7;
            this.name = "Multiplicative Calculus";
            this.t = 0;
            this.isUnlocked = false;
            this.currency = BigNumber.ONE;
            this.laplaceCurrency = BigNumber.ZERO;
            this.maxRho = BigNumber.ONE;
            this.pendingCompletions = 0;
            this.tickAccumulator = 0;
            this.lnQT = 0;
            this.updateGoal();

            this.c1 = {
                internalId: 1,
                description: (_) => Utils.getMath("c_{1} = 1.1^{" + this.c1.upgrade.level + "}"),
                info: (amount) => Utils.getMathTo("c_{1} = " + this.getC1(this.c1.upgrade.level), "c_{1} = " + this.getC1(this.c1.upgrade.level + amount)),
                costModel: new ExponentialCost(10, Math.log2(4)),
                laplaceUpgrade: false,
            }
            this.c2 = {
                internalId: 2,
                description: (_) => Utils.getMath("c_{2} = 2^{" + this.c2.upgrade.level + "}"),
                info: (amount) => Utils.getMathTo("c_{2} = " + this.getC2(this.c2.upgrade.level), "c_{2} = " + this.getC2(this.c2.upgrade.level + amount)),
                costModel: new ExponentialCost(1e5, Math.log2(1e7)),
                laplaceUpgrade: false
            }
            this.c1s = {
                internalId: 3,
                description: (_) => Utils.getMath("c_{1s} = e^{" + this.c1s.upgrade.level + "}"),
                info: (amount) => Utils.getMathTo("c_{1s} = " + this.getC1S(this.c1s.upgrade.level), "c_{1s} = " + this.getC1S(this.c1s.upgrade.level + amount)),
                costModel: new ExponentialCost(50, Math.log2(10)),
                maxLevel: 8,
                laplaceUpgrade: true
            }
            this.c2s = {
                internalId: 4,
                description: (_) => Utils.getMath("c_{2s} = " + this.getC2S(this.c2s.upgrade.level)),
                info: (amount) => Utils.getMathTo("c_{2s} = " + this.getC2S(this.c2s.upgrade.level), "c_{2s} = " + this.getC2S(this.c2s.upgrade.level + amount)),
                costModel: new FirstFreeCost(new ExponentialCost(1000, Math.log2(3))),
                laplaceUpgrade: true
            }

            this.sUpgrade = {
                internalId: 5,
                description: (_) => Utils.getMath("s = 0.9^{" + this.sUpgrade.upgrade.level + "}"),
                info: (amount) => Utils.getMathTo("s = " + this.getS(this.sUpgrade.upgrade.level).toFixed(3), "s = " + this.getS(Math.min(22, this.sUpgrade.upgrade.level + amount)).toFixed(3)),
                costModel: new ExponentialCost(100, Math.log2(10)),
                maxLevel: 22,
                laplaceUpgrade: false
            }
            this.lambdaUpgrade = {
                internalId: 6,
                description: (_) => Utils.getMath("\\lambda = " + this.getLambda(this.lambdaUpgrade.upgrade.level).toFixed(2)),
                info: (amount) => Utils.getMathTo("\\lambda = " + this.getLambda(this.lambdaUpgrade.upgrade.level).toFixed(2), "\\lambda = " + this.getLambda(Math.min(30, this.lambdaUpgrade.upgrade.level + amount)).toFixed(2)),
                costModel: new ExponentialCost(100, Math.log2(2)),
                maxLevel: 30,
                laplaceUpgrade: true
            }

            this.upgrades = [this.c1, this.c2, this.c1s, this.c2s, this.sUpgrade, this.lambdaUpgrade];
            for (var upgrade of this.upgrades) {
                let temp = upgradeFactory(this.systemId, upgrade, this);
                upgrade.upgrade = temp;
            }
        }

        getC1(level) { return BigNumber.from(1.1).pow(level); }
        getC2(level) { return BigNumber.TWO.pow(level); }
        getC1S(level) { return BigNumber.E.pow(level); }
        getC2S(level) { return Utils.getStepwisePowerSum(level, 2, 10, 0); }
        // Goal dex rises by 20 per tier. Reaching the goal banks
        // a pending completion without resetting the run, so
        // multiple tiers can be completed in one run. The decaying
        // multiplier bounds rho in a run, so over-banking stalls
        // against the ceiling without a goal-step modifier.
        goalDex() {
            return 60 + 20 * (a7Completions + this.pendingCompletions);
        }
        updateGoal() { this.goal = BigNumber.TEN.pow(this.goalDex()); }
        // Multiplicative Laplace transform with a decaying
        // multiplier: q_t^* = lambda^{exp(-t/T)}, T = 900s, so
        // (ln q_t)' = ln(lambda) exp(-t/T) and ln q_t accumulates
        // that integral per whole 1s tick (NOT lambda^t: raising
        // lambda must not apply retroactively to t already
        // accumulated, and the exp(-t/T) factor means q_t is
        // bounded by lambda^T however long a run idles).
        // rho = c1 c2 q_t - C instantaneously (not rho-dot).
        // ln q_t is a difference of exponentials, so its
        // multiplicative Laplace transform is easy: in the
        // s-domain q_s^s = lambda^{T/(T s + 1)}, i.e.
        // q_s = lambda^{T/(s (T s + 1))} (recovering the old
        // q_s^s = lambda^{1/s} as T -> infinity), and
        // Lambda-dot = 10 c1s c2s q_s. Cross-domain loop: s is
        // lowered with rho in the t-domain, lambda is raised with
        // Lambda in the s-domain.
        getLambda(level) { return 1 + a7LambdaPerLevel * level + getA7LambdaBoost(); } // base 1.9 at cap 30, plus Psi boost; Psi hidden until first hand-in
        getS(level) { return Math.pow(0.9, level); }
        getQT() { return BigNumber.TEN.pow(this.lnQT / Math.LN10); }
        getQS() {
            let lambda = this.getLambda(this.lambdaUpgrade.upgrade.level);
            let s = this.getS(this.sUpgrade.upgrade.level);
            return BigNumber.from(lambda).pow(a7DecaySeconds / (s * (a7DecaySeconds * s + 1)));
        }
        getLambdaRate() {
            return this.getC1S(this.c1s.upgrade.level)
                * this.getC2S(this.c2s.upgrade.level) * this.getQS() * 10;
        }
        // C = total rho spent on t-domain upgrades this run, derived
        // from upgrade levels (saved by the game, reset with upgrades
        // per run), so purchases genuinely remove rho.
        getSpentC() {
            return this.c1.costModel.getSum(0, this.c1.upgrade.level)
                + this.c2.costModel.getSum(0, this.c2.upgrade.level)
                + this.sUpgrade.costModel.getSum(0, this.sUpgrade.upgrade.level);
        }
        updateCurrency() {
            let rho = this.getC1(this.c1.upgrade.level)
                * this.getC2(this.c2.upgrade.level) * this.getQT()
                - this.getSpentC();
            this.currency = rho > BigNumber.ZERO ? rho : BigNumber.ZERO;
        }

        tick(elapsedTime, _) {
            let dt = elapsedTime;
            if (laplaceActive){
                this.laplaceCurrency += this.getLambdaRate() * dt;
            }
            else{
                // 1s tick rate: t advances in whole seconds, and
                // ln q_t accumulates ln(lambda) exp(-t/T) at the
                // CURRENT lambda. Lambda cannot change mid-tick (no
                // purchases while offline), so the integral over a
                // tick is exact for arbitrarily large dt (offline
                // progress) in O(1), and saturates at the q_t
                // ceiling instead of growing without bound.
                this.tickAccumulator += dt;
                let wholeSeconds = Math.floor(this.tickAccumulator);
                if (wholeSeconds > 0) {
                    this.tickAccumulator -= wholeSeconds;
                    let tBefore = this.t;
                    this.t += wholeSeconds;
                    this.lnQT += Math.log(this.getLambda(this.lambdaUpgrade.upgrade.level))
                        * a7DecaySeconds
                        * (Math.exp(-tBefore / a7DecaySeconds)
                            - Math.exp(-this.t / a7DecaySeconds));
                }
                this.updateCurrency();
            }
            if (this.currency > this.maxRho) this.maxRho = this.currency;
            // Bank pending tiers WITHOUT resetting the run: rho, t,
            // q_t, currencies and upgrades all carry on, the goal
            // rises by 20 dex per tier, so multiple tiers can be
            // completed in one run. Handing in (publication) ends
            // the run and converts pending tiers into Psi. The
            // while loop banks several tiers at once if a large
            // offline tick overshoots multiple goals.
            while (this.maxRho >= this.goal) {
                this.pendingCompletions += 1;
                this.updateGoal();
            }
        }

        unlockCondition() {
            return systems[0].currency >= BigNumber.TEN.pow(5000);
        }

        unlockConditionLatex() {
            return `\\rho \\geq 10^{5000}`;
        }

        rewardsList() {
            return [
                `Unlock $\\Psi$, an additional publication multiplier with $\\log_{10} \\Psi = 590 \\cdot \\max(0, \\log_{10} \\tau - 315) / 285$, and $A$, which pays instantly on hand-in: $\\log_{10} A = 32.4 (1 - e^{-12.88 (\\sqrt{n+4} - 2) / 32.4})$ where $n$ is tiers handed in. $\\Pi = \\Psi A \\min(\\tau^3/2, 10^{900})$.`,
                `The per-tick multiplier $q_t^* = \\lambda^{e^{-t/900}}$ decays every tick, so $q_t$ is bounded in a run and cannot be idled indefinitely. Each completion raises the tier $n$ by 1 and the goal exponent by 20. Multiple tiers can be completed in one run and handed in together; $A$ has a soft ceiling of $10^{32.4}$, so each further tier pays less than the one before.`,
                `Current tier $n = ${a7Completions}$, $A = 10^{${getADex().toFixed(1)}}$.`,
            ];
        }

        isCleared(){
            return this.pendingCompletions > 0;
        }

        primaryEquation() {
            theory.primaryEquationHeight = 82;
            let result = "\\begin{matrix}";
            if (!laplaceActive) {
                result += "q_t^* = \\lambda^{e^{-t/900}} \\\\";
                if (a7Completions > 0) result += "\\lambda = \\lambda_{0} + 1.9 (10^{0.00105 \\log_{10} \\Psi} - 1) \\\\";
                result += "\\rho = c_{1} c_{2} q_t - C, \\ C = " + this.getSpentC().toString();
            }
            else {
                result += "q_s^s = \\lambda^{900/(900s+1)} \\\\";
                result += "\\dot{\\Lambda} = 10 c_{1s} c_{2s} q_s";
            }
            result += "\\end{matrix}"
            return result;
        }

        secondaryEquation() {
            theory.secondaryEquationHeight = 100;
            theory.secondaryEquationScale = 1.4;
            let result = "\\begin{matrix}"
            result += "\\lambda = " + this.getLambda(this.lambdaUpgrade.upgrade.level).toFixed(2)
                + ", \\ s = " + this.getS(this.sUpgrade.upgrade.level).toFixed(3)
                + ", \\ n = " + a7Completions;
            result += "\\\\ \\rho_{\\max} = " + this.maxRho.toString()
                + " / " + this.goal.toString()
                + ", \\ \\text{pending} = " + this.pendingCompletions;
            result += "\\end{matrix}"
            return result;
        }

        tertiaryEquation() {
            return "t = " + this.t.toFixed(0)
                + (laplaceActive
                    ? ", \\ q_s = " + this.getQS().toString()
                    : ", \\ q_t = " + this.getQT().toString())
                + ", \\ \\dot{\\Lambda} = " + this.getLambdaRate().toString();
        }

        getInternalState() {
            return JSON.stringify({
                t: `${this.t}`,
                isUnlocked: `${this.isUnlocked}`,
                currency: `${this.currency.toBase64String()}`,
                laplaceCurrency: `${this.laplaceCurrency.toBase64String()}`,
                maxRho: `${this.maxRho.toBase64String()}`,
                pendingCompletions: `${this.pendingCompletions}`,
                tickAccumulator: `${this.tickAccumulator}`,
                lnQT: `${this.lnQT}`,
                // Redundant with the game's own upgrade saving (ids 701-706),
                // so levels survive regardless of restore order; C is
                // derived from the t-domain levels.
                upgradeLevels: this.upgrades.map(upgrade => upgrade.upgrade.level)
            })
        }

        setInternalState(state) {
            let values = JSON.parse(state);
            if('t' in values) { let t = parseFloat(values.t); if(isFinite(t)) this.t = Math.max(0, t); }
            if('pendingCompletions' in values) { let pending = parseInt(values.pendingCompletions); if(isFinite(pending)) this.pendingCompletions = Math.max(0, pending); }
            if('tickAccumulator' in values) { let acc = parseFloat(values.tickAccumulator); if(isFinite(acc)) this.tickAccumulator = Math.min(0.999999, Math.max(0, acc)); }
            if('isUnlocked' in values) { this.isUnlocked = values.isUnlocked === true || values.isUnlocked == "true"; }
            if(values.currency) this.currency = parseBigNumBSF(values.currency);
            if(values.laplaceCurrency) this.laplaceCurrency = parseBigNumBSF(values.laplaceCurrency);
            if(values.maxRho) this.maxRho = parseBigNumBSF(values.maxRho);
            if(Array.isArray(values.upgradeLevels)) {
                this.upgrades.forEach((upgrade, i) => {
                    let level = parseInt(values.upgradeLevels[i]);
                    if(isFinite(level) && level >= 0) upgrade.upgrade.level = level;
                });
            }
            if('lnQT' in values) {
                let lnQT = parseFloat(values.lnQT);
                if(isFinite(lnQT)) this.lnQT = Math.max(0, lnQT);
            } else {
                // Legacy save (pre-accumulation): q_t was lambda^t, so
                // preserve the saved q_t exactly as ln q_t = t ln(lambda)
                // at the restored lambda level.
                this.lnQT = this.t
                    * Math.log(this.getLambda(this.lambdaUpgrade.upgrade.level));
            }
            // Migration clamp: saves from before the decaying
            // multiplier could idle q_t/rho arbitrarily high in A7.
            // ln q_t, rho and pending are now bounded by design, so
            // clamp impossible values back to those bounds.
            if(this.lnQT > a7MaxLnQT) this.lnQT = a7MaxLnQT;
            if(this.maxRho > BigNumber.TEN.pow(4300)) this.maxRho = BigNumber.TEN.pow(4300);
            if(this.currency > BigNumber.TEN.pow(4300)) this.currency = BigNumber.TEN.pow(4300);
            if(this.pendingCompletions > 900) this.pendingCompletions = 900;
            // Goal depends on a7Completions, which the global loader
            // restores after the systems; it re-runs updateGoal() then.
            this.updateGoal();
        }

        processPublish(){
            resetUpgrades(this.upgrades);
            this.t = 0;
            this.tickAccumulator = 0;
            this.lnQT = 0;
            this.currency = BigNumber.ONE;
            this.laplaceCurrency = BigNumber.ZERO;
            this.maxRho = BigNumber.ONE;
            this.pendingCompletions = 0;
            this.updateGoal();
        }
    }


    class MainSystem extends System {
        constructor() {
            super();
            this.systemId = 0;
            this.s = BigNumber.from((1 + 5 ** 0.5) / 2 - 1);
            this.t = BigNumber.ZERO;
            this.q = BigNumber.ZERO;
            this.currency = BigNumber.ZERO;
            this.laplaceCurrency = BigNumber.ZERO;
            this.c1 = {
                internalId: 4,
                description: (_) => Utils.getMath("c_{1} = " + this.getC1(this.c1.upgrade.level)),
                info: (amount) => Utils.getMathTo("c_{1} = " + this.getC1(this.c1.upgrade.level), "c_{1} = " + this.getC1(this.c1.upgrade.level + amount)),
                costModel: rhoCost(7, 1.8, 9500),
                laplaceUpgrade: false,
            }

            this.c2 = {
                internalId: 2,
                description: (_) => Utils.getMath("c_{2} = 2^{" + this.c2.upgrade.level + "}"),
                info: (amount) => Utils.getMathTo("c_{2} = " + this.getC2(this.c2.upgrade.level), "c_{2} = " + this.getC2(this.c2.upgrade.level + amount)),
                costModel: rhoCost(Math.log10(750), 9, 2500),
                laplaceUpgrade: false
            }

            this.c3 = {
                internalId: 3,
                description: (_) => Utils.getMath("c_{3} = 2^{" + this.c3.upgrade.level + "}"),
                info: (amount) => Utils.getMathTo("c_{3} = " + this.getC3(this.c3.upgrade.level).toString(), "c_{3} = " + this.getC3(this.c3.upgrade.level + amount).toString()),
                costModel: rhoCost(2, 15, 2000),
                laplaceUpgrade: false
            }

            this.tdot = {
                internalId: 1,
                description: (_) => Utils.getMath("(\\dot{t})" + this.getTDotExponentText() + " = " + this.getTDot(this.tdot.upgrade.level)),
                info: (amount) => Utils.getMathTo("(\\dot{t})" + this.getTDotExponentText() + " = " + this.getTDot(this.tdot.upgrade.level), "(\\dot{t})" + this.getTDotExponentText() + " = " + this.getTDot(this.tdot.upgrade.level + amount)),
                costModel: new FirstFreeCost(new ExponentialCost(4e2, Math.log2(15))),
                laplaceUpgrade: false,
                maxLevel: 600
            }

            this.c1s = {
                internalId: 5,
                description: (_) => Utils.getMath("c_{1s} = e^{" + 0.5 * this.c1s.upgrade.level + "}"),
                info: (amount) => Utils.getMathTo("c_{1s} = " + this.getC1S(this.c1s.upgrade.level), "c_{1s} = " + this.getC1S(this.c1s.upgrade.level + amount)),
                costModel: lambdaCost(4, 24, 400),
                laplaceUpgrade: true,
            }

            this.c2s = {
                internalId: 6,
                description: (_) => Utils.getMath("c_{2s} = " + this.getC2S(this.c2s.upgrade.level)),
                info: (amount) => Utils.getMathTo("c_{2s} = " + this.getC2S(this.c2s.upgrade.level), "c_{2s} = " + this.getC2S(this.c2s.upgrade.level + amount)),
                costModel: chainedCost(5, 3, 1100, 1579, 132, true),
                laplaceUpgrade: true
            }

            this.lambda = {
                internalId: 7,
                description: (_) => Utils.getMath("\\lambda = " + this.calculateLambdaBase() + "^{" + (this.lambda.upgrade.level)+ "}"),
                info: (amount) => Utils.getMathTo("\\lambda = " + this.getLambda(this.lambda.upgrade.level), "\\lambda = " + this.getLambda(this.lambda.upgrade.level + amount)),
                costModel: new CompositeCost(36, new ExponentialCost(1e5, Math.log2(1e5)), new SuperExponentialCost(1e185, 1e5, 30).parseCustomCost()),
                isSuperExponentialCost: true,
                laplaceUpgrade: true,
            }
            this.lambdaExponent = {
                internalId: 8,
                description: (_) => Localization.getUpgradeIncCustomExpDesc("\\lambda", "0.05"),
                info: (_) => Localization.getUpgradeIncCustomExpInfo("\\lambda", "0.05"),
                costModel: new SuperExponentialCost(1e25, 1e10, 1e4).parseCustomCost(),
                isSuperExponentialCost: true,
                laplaceUpgrade: true,
            }
            this.tDotExponent = {
                internalId: 9,
                description: (_) => Localization.getUpgradeIncCustomExpDesc("\\dot{t}", 0.01),
                info: (_) => Localization.getUpgradeIncCustomExpInfo("\\dot{t}", 0.01),
                costModel: new ExponentialCost(BigNumber.TEN.pow(820), Math.log2(1e5)),
                laplaceUpgrade: false,
                isAvailable: false
            }
            this.omegaT = {
                internalId: 10,
                description: (_) => Utils.getMath("\\omega_{t} = 2^{" + this.omegaT.upgrade.level + "/10}"),
                info: (amount) => Utils.getMathTo("\\omega_{t} = " + this.getOmegaT(this.omegaT.upgrade.level), "\\omega_{t} = " + this.getOmegaT(this.omegaT.upgrade.level + amount)),
                costModel: rhoCost(1400, 16, 850),
                laplaceUpgrade: false,
            }
            this.omegaS = {
                internalId: 11,
                description: (_) => Utils.getMath("\\omega_{s} = 2^{" + this.omegaS.upgrade.level + "}"),
                info: (amount) => Utils.getMathTo("\\omega_{s} = " + this.getOmegaS(this.omegaS.upgrade.level), "\\omega_{s} = " + this.getOmegaS(this.omegaS.upgrade.level + amount)),
                costModel: lambdaCost(210, 1e4, 80),
                laplaceUpgrade: true,
            }

            this.upgrades = [this.tdot, this.c1, this.c2, this.c3, this.c1s, this.c2s, this.lambda, this.lambdaExponent, this.tDotExponent, this.omegaT, this.omegaS];
            for (var upgrade of this.upgrades) {
                let temp = upgradeFactory(this.systemId, upgrade, this);
                // this creates a 'pointer' to the real upgrade within the object instance
                upgrade.upgrade = temp;
            }
        }

        getC1(level) { return Utils.getStepwisePowerSum(level, 2, 10, 1); }
        getC2(level) { return BigNumber.TWO.pow(level); }
        getC3(level) { return BigNumber.TWO.pow(level); }
        getTDot(level) { return 0.05 * Utils.getStepwisePowerSum(level, 2, 10, 0).pow(1 + this.tDotExponent.upgrade.level * 0.01); }
        getTDotExponentText(){
            let level = this.tDotExponent.upgrade.level;
            if(level > 0){
                return "^{" + (1 + 0.01 * level).toFixed(2)+"}"
            }
            else{
                return "";
            }
        }
        getC1S(level) { return BigNumber.E.pow(level * 0.5); }
        getC2S(level) { return Utils.getStepwisePowerSum(level, 2, 10, 0); }
        calculateLambdaBase() { 
            let sum = 0;
            if(isChallengeCleared[0]) {
                for(var i = 0; i < isChallengeCleared.length; i++){
                    sum += isChallengeCleared[i]
                }
            }

            return 6 * 10 ** (lambdaBase.level) + 100 * sum;
        }
        getLambda(level) { return BigNumber.from(this.calculateLambdaBase()).pow(level);}
        getQS() { return (this.getC2S(this.c2s.upgrade.level).pow(2) * this.getC1S(this.c1s.upgrade.level) * this.s * (this.s + 1)); }
        getOmegaT(level) { return BigNumber.from(2).pow(0.1 * level); }
        getOmegaS(level) { return BigNumber.from(2).pow(level); }
        getOmega() { return (this.getOmegaT(this.omegaT.upgrade.level) * this.getOmegaS(this.omegaS.upgrade.level)); }
        tick(elapsedTime, multiplier, realElapsedTime = elapsedTime) {
            let dt = BigNumber.from(elapsedTime * multiplier);
            let bonus = theory.publicationMultiplier; // Psi/A outside min in getPublicationMultiplier
            if(automationEnabled){
                timer += realElapsedTime;
                if(laplaceActive && timer / 60 >= sDomainTime){
                    laplaceActive = false;
                    timer = 0;
                }
                else if(!laplaceActive && timer / 60 >= tDomainTime){
                    laplaceActive = true;
                    timer = 0;
                }
            }
        
            if (laplaceActive) {
                this.s += this.t * (1 - BigNumber.E.pow(-dt));
                this.t = this.t * BigNumber.E.pow(-dt);
                if (isChallengeCleared[5]) {
                    resonancePhase += getResonanceOmega() * realElapsedTime;
                    resonanceAmplitude = getResonanceFloor() + (resonanceAmplitude - getResonanceFloor()) * Math.exp(-getResonanceGamma() * realElapsedTime);
                    if (resonancePhase >= 2 * Math.PI) resonancePhase %= 2 * Math.PI;
                }
                this.laplaceCurrency += bonus.pow(getPiExponent()) * this.getOmega()
                * BigNumber.TWO.pow(getConvolutionCompletions())
                * BigNumber.E.pow(isChallengeCleared[5] ? resonanceAmplitude / 2 : 0)
                * this.getQS() * dt;
            }
            else {
                this.t += this.getTDot(this.tdot.upgrade.level) * dt;
                this.q = this.getC3(this.c3.upgrade.level) * (1 - BigNumber.E.pow(-1 * this.t));
                if (isChallengeCleared[5]) {
                    resonancePhase += getResonanceOmega() * realElapsedTime;
                    resonanceAmplitude = getResonanceFloor() + (resonanceAmplitude - getResonanceFloor()) * Math.exp(-getResonanceGamma() * realElapsedTime);
                    if (resonancePhase >= 2 * Math.PI) {
                        resonancePhase %= 2 * Math.PI;
                    }
                }
                this.currency += bonus * BigNumber.E.pow(isChallengeCleared[5] ? resonanceAmplitude : 0)
                * this.getOmega().pow(1 + isChallengeCleared[3] * (1 + this.t).log10() / 450)
                * this.getLambda(this.lambda.upgrade.level).pow(1 + this.lambdaExponent.upgrade.level * 0.05) * this.getC1(this.c1.upgrade.level).pow(1 + c1Exponent.level * 0.05) * this.getC2(this.c2.upgrade.level) * this.q * dt;
            }

            systems.forEach(system => {
                if (system.unlockCondition !== undefined && !system.isUnlocked) {
                    system.isUnlocked = system.unlockCondition();
                }
            })
        }

        getInternalState() {
            return JSON.stringify({
                s: `${this.s.toBase64String()}`,
                t: `${this.t.toBase64String()}`,
                q: `${this.q.toBase64String()}`,
                currency: `${this.currency.toBase64String()}`,
                laplaceCurrency: `${this.laplaceCurrency.toBase64String()}`
            })
        }

        setInternalState(state) {
            let values = JSON.parse(state);
            if(values.s) this.s = parseBigNumBSF(values.s);
            if(values.t) this.t = parseBigNumBSF(values.t);
            if(values.q) this.q = parseBigNumBSF(values.q)
            if(values.currency) this.currency = parseBigNumBSF(values.currency);
            if(values.laplaceCurrency) this.laplaceCurrency = parseBigNumBSF(values.laplaceCurrency);
        }

        primaryEquation() {
            theory.primaryEquationHeight = 75;
            let c1ExponentText = (c1Exponent.level > 0) ? "^{" + (1 + c1Exponent.level * 0.05).toFixed(2) + "}" : "";
            let lambdaExponentText = (this.lambdaExponent.upgrade.level > 0) ? "^{" + (1 + this.lambdaExponent.upgrade.level * 0.05).toFixed(2) + "}" : "";
            let omegaExponentText = isChallengeCleared[3] == 1? "^{" + (1 + isChallengeCleared[3] * (1 + this.t).log10() / 450).toNumber().toFixed(2) + "}" : "";
            let piExponentText = getPiExponent().toFixed(2)
            let result = "\\begin{matrix}";
            if (!laplaceActive) {
                result += "\\dot{\\rho} = c_{1} "  + c1ExponentText + " c_{2} " + (laplaceTransformUnlock.level > 0? "\\lambda" + lambdaExponentText : "")  + " q_t";
                if (isChallengeCleared[2] == 1) result += " \\Omega" + omegaExponentText;
                if (isChallengeCleared[5] == 1) result += " e^{R}";
                result += "\\\\ q_t = c_{3}(1-e^{-t})"
                if (isChallengeCleared[2] == 1) result += "\\\\ \\Omega = \\omega_{t} \\omega_{s}"
            }
            else {
                result += "\\dot{\\Lambda} = \\Pi^{" + piExponentText + "} q_{s}^{-1}"
                if (getConvolutionCompletions() > 0) result += " 2^{" + getConvolutionCompletions() + "}";
                if (isChallengeCleared[5] == 1) result += " e^{R/2}";
                if (isChallengeCleared[2] == 1) result += " \\Omega";
                result += "\\\\ q_s = \\frac{1}{c_{1s} c_{2s}^{2} s(s + 1)}"
                if (isChallengeCleared[2] == 1) result += "\\\\ \\Omega = \\omega_{t} \\omega_{s}"
            }
            result += "\\end{matrix}"
            return result;
        }

        secondaryEquation() {
            theory.secondaryEquationHeight = 75;
            theory.secondaryEquationScale = 1.4;
            if (laplaceActive) {
                // Equation while under Laplace transform
                let result = "\\begin{matrix}"
                result += "\\dot{t} = -t \\\\"
                result += "\\dot{s} = t"
                if (isChallengeCleared[5] == 1) result += "\\\\ R = " + resonanceAmplitude.toFixed(1) + " / " + getResonanceCap() + ", \\ \\Delta R = " + (getResonanceSwing() * Math.cos(resonancePhase)).toFixed(2) + " \\ (\\cos\\theta = " + Math.cos(resonancePhase).toFixed(2) + ")";
                result += "\\end{matrix}"
                return result
            }
            else {
                // Default case
                let result = "\\begin{matrix}"
                result += theory.latexSymbol + " = f(\\rho_{\\max})";
                if (isChallengeCleared[5] == 1) result += "\\\\ R = " + resonanceAmplitude.toFixed(1) + " / " + getResonanceCap() + ", \\ \\Delta R = " + (getResonanceSwing() * Math.cos(resonancePhase)).toFixed(2) + " \\ (\\cos\\theta = " + Math.cos(resonancePhase).toFixed(2) + ")";
                result += "\\end{matrix}"
                return result;
            }
        }

        tertiaryEquation() {
            let result = "t = " + this.t.toString() + ", s = " + this.s.toString() + ", ";
            if (laplaceActive) result += "q_s^{-1} = " + this.getQS().toString() + ", \\Pi = " + theory.publicationMultiplier.toString();
            else result += "q_t = " + this.q.toString();
            return result;
        }

        processPublish() {
            this.q = BigNumber.ONE;
            this.t = BigNumber.ZERO;
            this.s = BigNumber.from((1 + 5 ** 0.5) / 2 - 1)
            this.currency = BigNumber.ZERO;
            this.laplaceCurrency = BigNumber.ZERO;
            resetUpgrades(this.upgrades)
        }

    }
    
    systems = [new MainSystem(), new ChallengeOne(), new ChallengeTwo(), new ChallengeThree(), new ChallengeFour(), new ChallengeFive(), new ChallengeSix(), new ChallengeSeven()]
}

// Essentially performs a reset of the given upgrades without a publish
var resetUpgrades = (upgradeList) => {
    upgradeList.forEach(upgrade => {
        upgrade.upgrade.level = 0;
    })
}

var updateAvailability = () => {
    // Prevent the purchase of any upgrade while its system is not active
    let inactiveSystems = systems.filter(x => x.systemId != activeSystemId);
    inactiveSystems.forEach(system => {
        for (var upgrade of system.upgrades){
            upgrade.upgrade.isAvailable = false;
        }
    })

    for (var upgradeId in systems[activeSystemId].upgrades) {
        systems[activeSystemId].upgrades[upgradeId].upgrade.isAvailable = systems[activeSystemId].upgrades[upgradeId].laplaceUpgrade == laplaceActive
    }

    systems[0].tDotExponent.upgrade.isAvailable = isChallengeCleared[1] == 1 && !laplaceActive && activeSystemId == 0;
    systems[0].omegaT.upgrade.isAvailable = activeSystemId == 0 && isChallengeCleared[2] == 1 && !laplaceActive;
    systems[0].omegaS.upgrade.isAvailable = activeSystemId == 0 && isChallengeCleared[2] == 1 && laplaceActive;
    systems[3].resetT.isAvailable = activeSystemId == 3;
    systems[3].resetC1SandC2S.isAvailable = activeSystemId == 3;
    systems[4].resetT.isAvailable = activeSystemId == 4;
    systems[6].fireUpgrade.isAvailable = activeSystemId == 6 && !laplaceActive;
    challengeUnlock.isAvailable = c1Exponent.level >= 3 && piExponent.level >= 4 && lambdaBase.level >= 2;
    if (mainFireUpgrade) mainFireUpgrade.isAvailable = activeSystemId == 0 && isChallengeCleared[5] == 1;
    if (resonanceCapUpgrade) { resonanceCapUpgrade.isAvailable = isChallengeCleared[5] == 1; resonanceCapUpgrade.maxLevel = Math.max(resonanceCapUpgrade.level, 4 + (getConvolutionCompletions() >= 10 ? 3 : 0)); }
    if (resonanceGammaUpgrade) resonanceGammaUpgrade.isAvailable = isChallengeCleared[5] == 1;
}

/**
 * Performs a single update tick by updating all currencies.
 * @param {number} elapsedTime - Real elapsed time since last tick
 * @param {number} multiplier - Multiplier to the elapsed time to account for rewards. (either 1 or 1.5)
 */
var tick = (elapsedTime, multiplier) => {
    systems[activeSystemId].tick(activeSystemId == 0 ? elapsedTime * cheatSpeed : elapsedTime, multiplier, elapsedTime); // TEST BRANCH: main production at cheat speed (1-1000x), assignments/resonance/automation real time
    let barPhase = activeSystemId == 6 ? systems[6].phase : resonancePhase;
    resonanceBar.progress = (Math.cos(barPhase) + 1) / 2;
    resonanceBar.progressColor = Math.cos(barPhase) > 0.9 ? Color.fromHex("#2E9E4F") : uiAccent();
    a7TickBar.progress = activeSystemId == 7 ? Math.min(1, Math.max(0, systems[7].tickAccumulator)) : 0;
    if (activeSystemId > 0) bestMaxRhoDex[activeSystemId] = Math.max(bestMaxRhoDex[activeSystemId] || 0, systems[activeSystemId].maxRho.log10().toNumber());
    currency.value = systems[activeSystemId].currency;
    laplaceCurrency.value = systems[activeSystemId].laplaceCurrency;
    updateAvailability();
    theory.invalidatePrimaryEquation();
    theory.invalidateSecondaryEquation();
    theory.invalidateTertiaryEquation();
}

/**
 * Main formula.
 * @returns {String} LaTeX equation
 */
var getPrimaryEquation = () => {
    return systems[activeSystemId].primaryEquation();
};

/**
 * Formula right below the main one.
 * @returns {String} LaTeX equation
 */
var getSecondaryEquation = () => {
    return systems[activeSystemId].secondaryEquation();
};

/**
 * Formula at the bottom of the equation area.
 * @returns {String} LaTeX equation
 */
var getTertiaryEquation = () => {
    return systems[activeSystemId].tertiaryEquation();
};

/**
 * Defining this function activates 2D visualization.
 * Note: the point must be in the range [-3.4e38, 3.4e38] (single-precision floating point number)
 * @returns {number} Current graph value
 */
var get2DGraphValue = () => currency.value.sign * (BigNumber.ONE + currency.value.abs()).log10().toNumber();

/**
 * @param {String} symbol - LaTeX symbol to use in this formula instead of theory.latexSymbol
 * @returns {String} LaTeX representation of the publication multiplier formula
 */
// Short form only: full Psi/A definitions live in the Notebook
// (Formulae / tau menu), this popup formula must fit the screen.
var getPublicationMultiplierFormula = (symbol) => a7Completions > 0
    ? "\\Pi = \\Psi A \\min\\left(\\frac{" + symbol + "^{3}}{2}, 10^{" + piCapDex + "}\\right)"
    : "\\Pi = \\min\\left(\\frac{" + symbol + "^{3}}{2}, 10^{" + piCapDex + "}\\right)";

/**
 * @param {BigNumber} tau - Tau value at which the publication multiplier should be calculated
 * @returns {BigNumber} Publication multiplier. Note: The result will be clamped to [1,∞)
 */
var getPublicationMultiplier = (tau) => {
    let tauDex = tau.max(BigNumber.ONE).log10().toNumber();
    let piDex = 3 * tauDex;
    return BigNumber.TEN.pow(getPsiDex(tauDex) + getADex()
        + Math.min(piDex - Math.log10(2), piCapDex));
}

/**
 * Given the current state of the game, returns the value that tau should have.
 * The game keeps the maximum between the current value of tau and the value
 * returned by this function.
 * @returns {BigNumber} Note: The result will be clamped to [0,∞)
 */
var getTau = () => currency.value > BigNumber.ZERO
    ? BigNumber.TEN.pow(getTauDex(currency.value.log10().toNumber()))
    : BigNumber.ZERO;

/**
 * Given a value of tau, returns the corresponding value in currency.
 * This function is for display purpose only. All other calculations
 * regarding publication multipliers and milestone costs are done
 * in terms of tau.
 * Example:
 * var getCurrencyFromTau = (tau) => [tau.max(BigNumber.ONE).pow(10), currency.symbol];
 * @param {BigNumber} tau - The tau value to convert. Use the provided parameter since it may be different from the current tau value.
 * @returns {Array.<BigNumber,string>} A pair [currency, symbol] where 'currency' is the currency value corresponding to the tau parameter, and 'symbol' is the symbol of the returned currency. 
 */
var getCurrencyFromTau = (tau) => [BigNumber.TEN.pow(
    getRhoDexFromTauDex(tau.max(BigNumber.ONE).log10().toNumber())), currency.symbol];

/**
 * Called right after publishing.
 * A good place to reset your internal state.
 */
var postPublish = () => {
    changeLaplace(false, true);
    systems[activeSystemId].processPublish()
    theory.invalidateSecondaryEquation();
};

/**
 * You may have to keep track of some internal variables to help calculations.
 * If some values needs to be preserved when reloading the game, serialize
 * these values in the form of a string so that it is part of the save file.
 * @returns {String}
 */
var getInternalState = () => {
    let state = {}

    for (var system of systems) {
        state[system.systemId] = system.getInternalState();
    }

    return JSON.stringify({
        systems: state,
        completedChallenges: isChallengeCleared,
        convolutionAlpha: convolutionAlpha,
        bestMaxRhoDex: bestMaxRhoDex,
        resonancePhase: resonancePhase,
        resonanceAmplitude: resonanceAmplitude,
        phiDex: phiDex,
        lastA7MainDex: lastA7MainDex,
        a7Completions: a7Completions,
        aDexReleased: aDexReleased,
        laplaceActive: laplaceActive,
        activeSystemId: activeSystemId,
        timer: timer,
        tDomainTime: tDomainTime,
        sDomainTime: sDomainTime,
        automationEnabled: automationEnabled,
        cheatSpeed: cheatSpeed,
        cheatScaleRelease: cheatScaleRelease,
        cheatSlots: cheatSlots
    })
}

/**
 * Given the string that you provided with getInternalState, set the internal
 * state of the theory. This function needs to support empty/corrupted strings.
 * @param {String} state
 */
var setInternalState = (state) => {
    if(state != "") {
        let values = JSON.parse(state);
        if('systems' in values){
            for (var id in values.systems) {
                systems[id].setInternalState(values.systems[id])
            }
        }
        if('activeSystemId' in values) {
            activeSystemId = parseInt(values.activeSystemId);
            updateAvailability();
            theory.invalidatePrimaryEquation();
            theory.invalidateSecondaryEquation();
            theory.invalidateTertiaryEquation();
        }
        if('completedChallenges' in values && Array.isArray(values.completedChallenges)) {
            isChallengeCleared = values.completedChallenges;
            while(isChallengeCleared.length < 7) isChallengeCleared.push(0);
        }
        if('convolutionAlpha' in values) {
            convolutionAlpha = Math.max(-1, Math.min(0, parseFloat(values.convolutionAlpha)));
            if (systems[5]) systems[5].updateGoal();
        }
        if('bestMaxRhoDex' in values) bestMaxRhoDex = values.bestMaxRhoDex;
        if('resonancePhase' in values) resonancePhase = parseFloat(values.resonancePhase);
        if('resonanceAmplitude' in values) resonanceAmplitude = parseFloat(values.resonanceAmplitude);
        if('phiDex' in values) phiDex = parseFloat(values.phiDex);
        if('lastA7MainDex' in values) lastA7MainDex = parseFloat(values.lastA7MainDex);
        if('a7Completions' in values) {
            let completions = parseInt(values.a7Completions);
            if(isFinite(completions)) a7Completions = Math.max(0, completions);
            if(a7Completions > 0) isChallengeCleared[6] = 1;
            // Systems were restored before a7Completions, so Assignment 7
            // computed its goal without the handed-in tiers. Recompute it
            // now, otherwise the stale low goal banks a spurious tier and
            // wipes the run on the first tick after load.
            if(systems[7]) {
                // Clamp legacy pending tiers to what maxRho could
                // actually have banked: tier k needs goal
                // e(60+20(n+k-1)) reached.
                let maxDex = systems[7].maxRho.log10().toNumber();
                let maxPending = Math.max(0, Math.floor((maxDex - 60) / 20) - a7Completions + 1);
                if(systems[7].pendingCompletions > maxPending)
                    systems[7].pendingCompletions = maxPending;
                systems[7].updateGoal();
            }
        }
        if('aDexReleased' in values) {
            let released = parseFloat(values.aDexReleased);
            if(isFinite(released)) aDexReleased = Math.max(0, released);
        } else if(a7Completions > 0) {
            aDexReleased = getATargetDex(); // legacy save: A fully available
        }
        if('laplaceActive' in values) { changeLaplace(values.laplaceActive, true); }
        if('timer' in values) timer = parseFloat(values.timer);
        if('tDomainTime' in values) {
            tDomainTime = parseInt(values.tDomainTime);
            tDomainSlider.value = tDomainTime;
        }
        if('sDomainTime' in values) {
            sDomainTime = parseInt(values.sDomainTime);
            sDomainSlider.value = sDomainTime;
        }
        if('automationEnabled' in values) {
            automationEnabled = values.automationEnabled === true;
            autoLaplaceToggle.isToggled = automationEnabled;
        }
        if('cheatSpeed' in values) {
            let speed = parseFloat(values.cheatSpeed);
            if(isFinite(speed)) cheatSpeed = Math.max(1, Math.min(1000, speed));
            if(typeof cheatSpeedSlider !== "undefined" && cheatSpeedSlider) cheatSpeedSlider.value = Math.log10(cheatSpeed);
        }
        if('cheatScaleRelease' in values) {
            cheatScaleRelease = values.cheatScaleRelease === true;
            if(typeof cheatReleaseToggle !== "undefined" && cheatReleaseToggle) cheatReleaseToggle.isToggled = cheatScaleRelease;
        }
        if('cheatSlots' in values && Array.isArray(values.cheatSlots)) {
            cheatSlots = [values.cheatSlots[0] || null, values.cheatSlots[1] || null, values.cheatSlots[2] || null];
        }
    }
};

// UI Sliders
var tDomainSlider = ui.createSlider({
    value: tDomainTime,
    minimum: 1,
    maximum: 60,
    onValueChanged: () => {
        tDomainTime = Math.round(tDomainSlider.value)
    }
}); 
var sDomainSlider = ui.createSlider({
    value: sDomainTime,
    minimum: 1,
    maximum: 60,
    onValueChanged: () => {
        sDomainTime = Math.round(sDomainSlider.value)
    }
});

var autoLaplaceToggle = ui.createSwitch({
    isToggled: automationEnabled,
    onToggled: () => {
        automationEnabled = autoLaplaceToggle.isToggled;
        timer = 0;
    }
});

// UI

var laplaceButton = ui.createButton({
    text: !laplaceActive ? "Apply Laplace Transform" : "Invert Laplace Transform",
    horizontalOptions: LayoutOptions.FILL_AND_EXPAND,
    margin: new Thickness(5, 0, 5, 0),
    onClicked: () => {
        changeLaplace(!laplaceActive);
        updateAvailability();
    },
    column: 0,
    row: 0,
});

var resonanceMenu = ui.createPopup({
    isPeekable: true,
    title: "Resonance",
    content: uiMenuStack([
        uiHeading("Resonance"),
        uiCard([
            uiRewardNoteLabel("Fire impulses in phase ($\\theta$ near 0, $\\cos\\theta$ near 1) to build amplitude $R$. In the t-domain, $\\dot{\\rho}$ is multiplied by $e^{R}$."),
            uiRewardNoteLabel("In the s-domain, $\\dot{\\Lambda}$ is multiplied by $e^{R/2}$, so build $R$ in the t-domain, then transform to cash it in as $\\Lambda$ before it decays."),
            uiRewardNoteLabel("$R$ decays at rate $\\gamma$ and is capped at $R_{\\max}$. Firing out of phase ($\\cos\\theta < 0$) reduces $R$, and firing resets $\\theta$ to $\\pi$, so the next peak is $\\pi/\\omega$ seconds later."),
            uiRewardNoteLabel("Decay: $R(t) = R_{\\text{floor}} + (R_0 - R_{\\text{floor}}) e^{-\\gamma t}$, where Convolution completions raise $R_{\\text{floor}}$ by $15\\%$ of $R_{\\max}$ per layer for the first six layers, then $2.5\\%$ per layer to $100\\%$. The excess above the floor halves every $\\ln 2/\\gamma$ seconds, so between rhythm presses it keeps a factor $e^{-\\gamma\\pi/\\omega}$. Each damping level multiplies $\\gamma$ by 0.95."),
            uiRewardNoteLabel("It is recommended to complete a Convolution approximately every time $\\log_{10}\\rho$ rises by 300, rather than grinding layers early or leaving them late."),
        ])
    ])
});

var resonanceButton = ui.createButton({
    text: "Fire Impulse",
    horizontalOptions: LayoutOptions.FILL_AND_EXPAND,
    margin: new Thickness(5, 0, 5, 0),
    onClicked: () => fireResonanceImpulse(),
    isVisible: () => activeSystemId == 0 && isChallengeCleared[5] == 1,
    column: 1,
    row: 0,
});

var resonanceBar = ui.createProgressBar({
    progressColor: uiAccent(),
    progress: 0,
    heightRequest: 6,
    margin: new Thickness(10, 2, 10, 2),
    isVisible: () => (activeSystemId == 0 && isChallengeCleared[5] == 1) || activeSystemId == 6,
    row: 3,
});

// Assignment 7 ticks once per second (t advances in whole seconds);
// this bar fills over that second. SDK ImageSource has no clock/timer
// icon, so a "1s" label sits beside the bar instead.
var a7TickBar = ui.createProgressBar({
    progressColor: uiAccent(),
    progress: 0,
    heightRequest: 6,
    margin: new Thickness(4, 2, 10, 2),
    verticalOptions: LayoutOptions.CENTER,
    column: 1,
});
var a7TickRow = ui.createGrid({
    row: 0,
    columnDefinitions: ["auto", "*"],
    columnSpacing: 0,
    horizontalOptions: LayoutOptions.FILL_AND_EXPAND,
    isVisible: () => activeSystemId == 7,
    children: [
        ui.createLabel({
            text: "1s",
            fontSize: 11,
            textColor: uiAccent(),
            verticalTextAlignment: TextAlignment.CENTER,
            margin: new Thickness(10, 0, 0, 0),
            column: 0,
        }),
        a7TickBar,
    ]
});

var tauInfoMenu = ui.createPopup({
    isPeekable: true,
    title: "Tau",
    content: ui.createScrollView({
        heightRequest: 420,
        content: uiMenuStack([
            uiHeading("τ"),
            uiCard([
                ui.createLatexLabel({ fontSize: 11, text: () => Utils.getMath("\\log_{10} \\tau = \\begin{cases} 0.05 r & r \\leq 5000 \\\\ 250 + 0.07(r - 5000) & r > 5000 \\end{cases}") }),
                ui.createLatexLabel({ text: "where $r = \\log_{10} \\rho_{\\max}$." }),
            ]),
            uiCard([
                uiRewardNoteLabel("So the first $10^{5000}$ of $\\rho$ is worth $10^{250}$ of $\\tau$, and the final $10^{5000}$ another $10^{350}$, capping $\\tau$ at $10^{600}$."),
            ]),
            uiCard([
                ui.createLatexLabel({ text: () => a7Completions > 0 ? "$\\Pi = \\Psi A \\min(\\tau^{3}/2, 10^{900})$, $\\log_{10} \\Psi = 590 \\max(0, \\log_{10} \\tau - 315)/285$, $\\log_{10} A = 32.4 (1 - e^{-12.88 (\\sqrt{n+4} - 2)/32.4})$ ($n = " + a7Completions + "$, $A = 10^{" + getADex().toFixed(1) + "}$, paid instantly on hand-in)." : "$\\Pi = \\min(\\tau^{3}/2, 10^{900})$" }),
            ]),
        ])
    })
});

var tauInfoButton = ui.createButton({
    text: "τ / Π info",
    horizontalOptions: LayoutOptions.FILL_AND_EXPAND,
    margin: new Thickness(5, 0, 5, 0),
    onClicked: () => tauInfoMenu.show(),
    isVisible: () => activeSystemId == 0,
    column: 1,
    row: 1,
});



// ---- Cheat menu (test branch only) ----
// Preset breakpoints jump the internal state to roughly that stage:
// cleared flags, Convolution layers, A7 tiers (A instant),
// milestones/permanents maxed for the stage, main rho/Lambda set, all
// system upgrades reset (buy-all from there). The menu is one list
// of 14 breakpoint save-slot buttons; each loads that breakpoint.
// LIMIT: tau and the publication multiplier are owned by the game,
// not the theory, so jumping/loading backwards cannot lower them.
// Publish after a jump to refresh Pi; use a fresh save for a true
// rollback to an earlier breakpoint.
var cheatBreakpoints = [
    { name: "Fresh start", rhoDex: 0, cleared: 0, conv: 0, a7: 0 },
    { name: "A1 unlock (Lambda e35)", rhoDex: 20, lambdaDex: 35, cleared: 0, conv: 0, a7: 0 },
    { name: "A2 unlock (t e20)", rhoDex: 60, cleared: 1, conv: 0, a7: 0 },
    { name: "A3 unlock (rho e1385)", rhoDex: 1385, cleared: 2, conv: 0, a7: 0 },
    { name: "A4 unlock (rho e2400)", rhoDex: 2400, cleared: 3, conv: 0, a7: 0 },
    { name: "Convolution 1 gate (rho e3400)", rhoDex: 3400, cleared: 4, conv: 0, a7: 0 },
    { name: "A6 unlock (Convolution 2 done)", rhoDex: 4000, cleared: 5, conv: 2, a7: 0 },
    { name: "A7 unlock (rho e5000)", rhoDex: 5000, cleared: 6, conv: 5, a7: 0 },
    { name: "Pi cap (rho e6000, A7 x10)", rhoDex: 6000, cleared: 7, conv: 7, a7: 10 },
    { name: "Convolution 10 gate (rho e7600)", rhoDex: 7600, cleared: 7, conv: 9, a7: 20 },
    { name: "rho e8000 (A7 x25)", rhoDex: 8000, cleared: 7, conv: 10, a7: 25 },
    { name: "rho e9000 (A7 x35)", rhoDex: 9000, cleared: 7, conv: 10, a7: 35 },
    { name: "Near end (rho e9900, A7 x41)", rhoDex: 9900, cleared: 7, conv: 10, a7: 41 },
    { name: "End (rho e10000, A7 x42)", rhoDex: 10000, cleared: 7, conv: 10, a7: 42 },
];
var cheatRefresh = () => {
    currency.value = systems[activeSystemId].currency;
    laplaceCurrency.value = systems[activeSystemId].laplaceCurrency;
    updateAvailability();
    theory.invalidatePrimaryEquation();
    theory.invalidateSecondaryEquation();
    theory.invalidateTertiaryEquation();
};
var cheatApplyBreakpoint = (bp) => {
    changeLaplace(false, true);
    activeSystemId = 0;
    for (let system of systems) system.processPublish();
    isChallengeCleared = [0, 1, 2, 3, 4, 5, 6].map(i => i < bp.cleared ? 1 : 0);
    convolutionAlpha = -bp.conv / 10;
    a7Completions = bp.a7;
    aDexReleased = getADex(); // legacy field; A is instant
    bestMaxRhoDex = [0, 0, 0, 0, 0, 0, 0, 0];
    resonancePhase = Math.PI;
    resonanceAmplitude = getResonanceFloor();
    // Milestones/permanents appropriate to the stage.
    c1Exponent.level = bp.rhoDex >= 60 ? 3 : 0;
    piExponent.level = bp.rhoDex >= 60 ? 4 : 0;
    lambdaBase.level = bp.rhoDex >= 60 ? 2 : 0;
    challengeUnlock.level = bp.rhoDex >= 60 ? 1 : 0;
    laplaceTransformUnlock.level = bp.rhoDex >= 20 ? 1 : 0;
    if (resonanceCapUpgrade) { resonanceCapUpgrade.maxLevel = Math.max(resonanceCapUpgrade.level, bp.conv >= 10 ? 7 : 4); resonanceCapUpgrade.level = bp.cleared >= 6 ? (bp.conv >= 10 ? 7 : 4) : 0; }
    if (resonanceGammaUpgrade) resonanceGammaUpgrade.level = bp.cleared >= 6 ? 5 : 0;
    if (resonanceOmegaUpgrade) resonanceOmegaUpgrade.level = 0;
    for (let i = 1; i <= 7; i++) systems[i].isUnlocked = i <= bp.cleared + 1;
    systems[5].updateGoal();
    systems[7].updateGoal();
    systems[0].currency = bp.rhoDex > 0 ? BigNumber.TEN.pow(bp.rhoDex) : BigNumber.ZERO;
    systems[0].laplaceCurrency = BigNumber.TEN.pow(bp.lambdaDex !== undefined ? bp.lambdaDex : Math.max(0, bp.rhoDex));
    systems[0].t = bp.cleared >= 1 ? BigNumber.TEN.pow(20) : BigNumber.ZERO;
    cheatRefresh();
};
var cheatSnapshot = () => {
    let slots = cheatSlots;
    cheatSlots = [null, null, null]; // avoid nesting slots inside a slot
    let internal = getInternalState();
    cheatSlots = slots;
    return JSON.stringify({
        internal: internal,
        upgradeLevels: systems.map(system => system.upgrades.map(u => u.upgrade.level)),
        milestones: [c1Exponent.level, piExponent.level, lambdaBase.level, challengeUnlock.level],
        permanents: [laplaceTransformUnlock.level,
            resonanceCapUpgrade ? resonanceCapUpgrade.level : 0,
            resonanceGammaUpgrade ? resonanceGammaUpgrade.level : 0,
            resonanceOmegaUpgrade ? resonanceOmegaUpgrade.level : 0],
    });
};
var cheatLoadSnapshot = (slot) => {
    if (!slot) return;
    let data = JSON.parse(slot);
    let slots = cheatSlots;
    setInternalState(data.internal);
    cheatSlots = slots; // loading a slot must not wipe the other slots
    if (Array.isArray(data.upgradeLevels)) {
        systems.forEach((system, i) => {
            if (Array.isArray(data.upgradeLevels[i]))
                system.upgrades.forEach((u, j) => {
                    let level = parseInt(data.upgradeLevels[i][j]);
                    if (isFinite(level) && level >= 0) u.upgrade.level = level;
                });
        });
    }
    if (Array.isArray(data.milestones)) {
        c1Exponent.level = data.milestones[0] || 0;
        piExponent.level = data.milestones[1] || 0;
        lambdaBase.level = data.milestones[2] || 0;
        challengeUnlock.level = data.milestones[3] || 0;
    }
    if (Array.isArray(data.permanents)) {
        laplaceTransformUnlock.level = data.permanents[0] || 0;
        if (resonanceCapUpgrade) resonanceCapUpgrade.level = data.permanents[1] || 0;
        if (resonanceGammaUpgrade) resonanceGammaUpgrade.level = data.permanents[2] || 0;
        if (resonanceOmegaUpgrade) resonanceOmegaUpgrade.level = data.permanents[3] || 0;
    }
    if (systems[5]) systems[5].updateGoal();
    if (systems[7]) systems[7].updateGoal();
    cheatRefresh();
};
var cheatConfirm = (text, action) => {
    let menu;
    menu = ui.createPopup({
        title: "Cheat menu",
        content: uiMenuStack([
            uiCard([ui.createLatexLabel({ text: text, horizontalTextAlignment: TextAlignment.CENTER })]),
            ui.createGrid({
                columnDefinitions: ["1*", "1*"],
                children: [
                    ui.createButton({ column: 0, text: "Apply", onClicked: () => { action(); menu.hide(); } }),
                    ui.createButton({ column: 1, text: "Cancel", onClicked: () => menu.hide() }),
                ]
            }),
        ])
    });
    menu.show();
};
// Fresh controls on every open: a view keeps its parent after the popup
// closes, so re-adding cached controls throws "This view already has a
// parent" on reopen. Globals track the latest instances for load sync.
var cheatSpeedSlider = null;
var cheatReleaseToggle = null;
var createCheatMenu = () => {
    cheatSpeedSlider = ui.createSlider({
        value: Math.log10(cheatSpeed),
        minimum: 0,
        maximum: 3,
        onValueChanged: () => {
            cheatSpeed = Math.max(1, Math.min(1000, Math.round(Math.pow(10, cheatSpeedSlider.value))));
        }
    });
    cheatReleaseToggle = ui.createSwitch({
        isToggled: cheatScaleRelease,
        onToggled: () => { cheatScaleRelease = cheatReleaseToggle.isToggled; }
    });
    let speedButtons = [1, 10, 100, 1000].map((speed, i) => ui.createButton({
        column: i, text: speed + "x",
        onClicked: () => { cheatSpeed = speed; cheatSpeedSlider.value = Math.log10(speed); },
    }));
    return ui.createPopup({
        isPeekable: true,
        title: "Cheat menu (test branch)",
        content: ui.createScrollView({
            heightRequest: 520,
            content: uiMenuStack([
                uiHeading("Cheat menu"),
                uiCard([
                    ui.createLatexLabel({ text: () => "Main-game speed: " + cheatSpeed + "x (assignments real time)" }),
                    cheatSpeedSlider,
                    ui.createGrid({ columnDefinitions: ["1*", "1*", "1*", "1*"], children: speedButtons }),
                    ui.createLatexLabel({ text: "Scale A-release with speed (legacy; A is instant now)" }),
                    cheatReleaseToggle,
                ]),
                uiHeading("Breakpoint save slots"),
                uiCard([ui.createLatexLabel({
                    text: "Jumping sets rho, cleared assignments, Convolution layers and A7 tiers for that stage (A pays instantly, upgrades reset - buy all). Publish after jumping to refresh Pi. Tau/Pi cannot go down, so jumping backwards keeps the higher tau.",
                })]),
                ...cheatBreakpoints.map((bp, i) => uiMenuButton((i + 1) + ". Load: " + bp.name,
                    () => cheatConfirm("Load breakpoint save " + (i + 1) + ": " + bp.name + "?", () => cheatApplyBreakpoint(bp)))),
            ])
        })
    });
};
var cheatButton = ui.createButton({
    text: "Cheat",
    horizontalOptions: LayoutOptions.FILL_AND_EXPAND,
    margin: new Thickness(5, 0, 5, 0),
    onClicked: () => createCheatMenu().show(),
    column: 2,
    row: 0,
});

var createStatsMenu = () => {
    let labels = [];
    for (let i = 1; i <= 7; i++) {
        if (isChallengeCleared[i - 1] == 1) {
            let best = Math.max(bestMaxRhoDex[i] || 0, systems[i].maxRho.log10().toNumber(), systems[i].goal.log10().toNumber());
            labels.push(ui.createLatexLabel({ text: systems[i].name + ": $\\rho_{\\max} = " + BigNumber.TEN.pow(best).toString(2) + "$" }));
        }
    }
    if (labels.length == 0) labels.push(ui.createLatexLabel({ text: "No assignments completed yet." }));
    return ui.createPopup({
        isPeekable: true,
        title: "Statistics",
        content: uiMenuStack([uiHeading("Statistics"), uiDivider(), uiCard(labels)])
    });
};

var laplaceTransformNotes = "My professor has given us a project: to reach infinity like he did for his most famous paper.\n\nI have come across something in my research. A technique to convert a complicated problem in the time domain to the s domain: the Laplace Transform. My idea is to approach the problem from the s domain and use it to help my progress in the t domain.";

var assignmentNotes = {
    1: "The work on my project is going well so far, however I should research other applications to enhance my progress.\n\nI will start with the basics. Trigonometry should help me understand the applications of Laplace Transforms to waveforms.",
    2: "I was experimenting with Laplace Transforms and I got stuck on this formula. It seems that no matter how long I wait, I can't make any progress.\n\nMaybe I'll have better luck in the s domain?",
    3: "I just attended a lecture today showing the application of Laplace Transforms to differential equations. I can use them to convert a differential equation into a simple algebraic problem in the s domain and convert my answer back to find the solution in the t domain. This might be useful for my project...",
    4: "I discovered unit step functions recently, this has the value of 1 after a certain time otherwise it has the value of 0. I can use this to toggle on or off certain functions, or in real life signals.\n\nThis seems like a useful tool to avoid unhelpful functions, in earlier work, rather than relying on impossible values of time.",
    5: "Differential equations were promising, but I've found an even better approach. I can take the convolution of two functions - a kind of average of the two - which has a nice result in the s domain as a simple product of the two.\n\nThis seems promising because I can now change the parameters of functions and model the effects in the s domain.",
    6: "The Dirac Delta function is interesting, it's defined as equal to zero everywhere except when t = 0 where it reaches infinity. The curios part is the total area covered is exactly equal to 1...\n\nI might try to apply this to oscillating systems. If I can apply an impulse at precisely the right moment I might be able to do something with this...",
    7: "I finally understand what my professor truly wants me to do in this project. He does not want us just to emulate him, he wants us to produce a novel technique.\n\nSo far I have only been looking at conventional calculus techniques. Limits, integrals, derivatives, etc. The multiplicative derivative seems like a promising alternative.\n\nRather than analysing the limits of a difference in values what if I analysed the limits of a ratio of values? I would able to model how fast my simulation multiplies per tick rather than its growth rate! I only care about orders of magnitude anyway, this seems like a much more sensible approach.",
};


var rewardNotes = {
    1: "Completing this unlocked automation: the Laplace Transform can be applied and inverted based on a timer. Each first completion of an assignment also adds 100 to the base of $\\lambda$, so finishing more assignments makes $\\lambda$ grow faster.",
    2: "The reward increases the exponent on $\\dot{t}$, so time itself flows faster in the t-domain. Formula: exponent $= 1 + 0.01 \\cdot \\text{level}$.",
    3: "$\\Omega = \\omega_{t} \\cdot \\omega_{s}$. Allows a common multiplier across both domains to smooth progression.",
    4: "$\\Omega$ gains an exponent that grows with the value of $t$. Formula: $\\Omega \\rightarrow \\Omega^{1 + \\log_{10}(1+t)/450}$.",
    5: "Repeatable ten times. Each completion lowers $\\alpha$ by 0.1 (to $-1$) which increases the difficulty; goals rise by 5 OoM per layer, with a further 5 OoM on layers 7-10. The reward doubles $\\Lambda$ production, and raises the floor of $R$: 15\\% of $R_{\\max}$ per layer for the first six layers, then 2.5\\% per layer to 100\\%. The tenth completion also raises the resonance cap upgrade limit by 3 levels.\n\nRecommended to push the main game after each completion before attempting the next tier.",
    7: "Here the multiplicative Laplace transform is used: $q_t^* = \\lambda^{e^{-t/900}}$ and $\\rho = c_{1}c_{2} q_t - C$, where $C$ is the total $\\rho$ spent on upgrades this run. The multiplier decays every tick, so $q_t$ saturates instead of growing forever and a run cannot be idled indefinitely. Lower $s$ in the t-domain and raise $\\lambda$ in the s-domain ($\\lambda = 1 + 0.03 \\cdot \\text{level}$, cap 30); after the first hand-in $\\lambda$ also gains $1.9 (10^{0.00105 \\log_{10} \\Psi} - 1)$. Tiers are unlimited to attempt, each completion raises $n$ by 1 and the goal exponent by 20, and multiple tiers can be completed in one run and handed in together. The reward is $\\Psi$ with $\\log_{10} \\Psi = 590 \\max(0, \\log_{10} \\tau - 315)/285$, together with $A$ paying instantly on hand-in, $\\log_{10} A = 32.4 (1 - e^{-12.88 (\\sqrt{n+4} - 2)/32.4})$: a square root inside a soft ceiling of $10^{32.4}$, so bulk completions are allowed but each further tier pays less. $\\Pi = \\Psi \\cdot A \\cdot \\min(\\tau^{3}/2, 10^{900})$.",
};

var createNotesMenu = () => ui.createPopup({
    isPeekable: true,
    title: "Notes",
    content: uiMenuStack([
        uiHeading("Notes"),
        uiDivider(),
        uiMenuButton("Laplace Transforms", () => ui.createPopup({
            isPeekable: true,
            title: "Laplace Transforms",
            content: uiMenuStack([
                uiHeading("Laplace Transforms"),
                uiCard([uiNoteLabel(laplaceTransformNotes)])
            ])
        }).show()),
        ...[1,2,3,4,5,6,7].map(i => ui.createFrame({
            cornerRadius: 10, hasShadow: false, heightRequest: 48,
            borderColor: uiAccent(), backgroundColor: Color.MEDIUM_BACKGROUND,
            padding: new Thickness(10, 6, 10, 6), margin: new Thickness(0, 3, 0, 3),
            opacity: () => systems[i] && systems[i].isUnlocked ? 1 : 0.45,
            content: ui.createLatexLabel({
                horizontalTextAlignment: TextAlignment.CENTER,
                verticalTextAlignment: TextAlignment.CENTER,
                text: () => !systems[i] ? "???" : ((i > 1 && !systems[i - 1].isUnlocked) ? "???" : systems[i].name) + (systems[i].isUnlocked ? "" : " - Locked"),
            }),
            onTouched: (e) => {
                if (!e.type.isReleased() || !systems[i].isUnlocked) return;
                ui.createPopup({
                    isPeekable: true,
                    title: systems[i].name,
                    content: uiMenuStack([
                        uiHeading(systems[i].name),
                        uiCard(i == 1 ? [uiNoteLabel(assignmentNotes[i]), ui.createImage({
                            source: ImageSource.fromUri("https://raw.githubusercontent.com/lrobt97/Laplace-Transform/test-sped-up/images/sketch_trig.png"),
                            useTint: false, widthRequest: 260, heightRequest: 110,
                            aspect: Aspect.ASPECT_FILL, horizontalOptions: LayoutOptions.CENTER,
                        })] : i == 4 ? [uiNoteLabel(assignmentNotes[i]), ui.createImage({
                            source: ImageSource.fromUri("https://raw.githubusercontent.com/lrobt97/Laplace-Transform/test-sped-up/images/sketch_step.png"),
                            useTint: false, widthRequest: 260, heightRequest: 110,
                            aspect: Aspect.ASPECT_FILL, horizontalOptions: LayoutOptions.CENTER,
                        })] : i == 6 ? [uiNoteLabel(assignmentNotes[i]), ui.createImage({
                            source: ImageSource.fromUri("https://raw.githubusercontent.com/lrobt97/Laplace-Transform/test-sped-up/images/sketch_delta.png"),
                            useTint: false, widthRequest: 260, heightRequest: 110,
                            aspect: Aspect.ASPECT_FILL, horizontalOptions: LayoutOptions.CENTER,
                        })] : i == 5 ? [uiNoteLabel(assignmentNotes[i]), ui.createImage({
                            source: ImageSource.fromUri("https://raw.githubusercontent.com/lrobt97/Laplace-Transform/test-sped-up/images/sketch_convolution.png"),
                            useTint: false, widthRequest: 300, heightRequest: 110,
                            aspect: Aspect.ASPECT_FILL, horizontalOptions: LayoutOptions.CENTER,
                        }), uiNoteLabel("sketch copied from a paper I found - 'Representation of the convolution of a boxcar function with itself', ResearchGate. box * box = triangle, who knew")] : [uiNoteLabel(assignmentNotes[i])]),
                    ])
                }).show();
            },
        }))
    ])
});

var createFormulaeMenu = () => {
    let rewardButtons = [1,2,3,4,5,7]
        .filter(i => isChallengeCleared[i - 1] == 1 && rewardNotes[i])
        .map(i => uiMenuButton(systems[i].name, () => ui.createPopup({
            isPeekable: true,
            title: systems[i].name,
            content: uiMenuStack([
                uiHeading(systems[i].name),
                uiCard([uiRewardNoteLabel(rewardNotes[i])])
            ])
        }).show()));
    return ui.createPopup({
        isPeekable: true,
        title: "Formulae",
        content: uiMenuStack([
            uiHeading("Formulae"),
            uiDivider(),
            uiMenuButton("Resonance", () => resonanceMenu.show()),
            uiMenuButton("$\\tau$ explanation", () => tauInfoMenu.show()),
            ...(rewardButtons.length ? rewardButtons : [uiCard([uiNoteLabel("Complete an assignment to unlock its formulae.")])])
        ])
    });
};

var createBibliographyMenu = () => {
    let entries = ["Paul's Online Notes - Laplace Transforms (tutorial.math.lamar.edu). Clearest explanation I found, with tables. Start here.",
        "Khan Academy - Laplace transform (khanacademy.org). Good for the basics and worked examples.",
        "Wolfram MathWorld - Laplace Transform, Dirac Delta Function, Convolution (mathworld.wolfram.com). For checking definitions and transform pairs."];
    if (systems[3] && systems[3].isUnlocked) entries.push("MIT OpenCourseWare 18.03 - Differential Equations (ocw.mit.edu). The Laplace lectures cover convolution and Dirac delta properly.");
    if (systems[5] && systems[5].isUnlocked) entries.push("3Blue1Brown - 'But what is a convolution?' (YouTube). The boxcar sketch in my Convolution notes is after a ResearchGate figure, but this video is what made it click.");
    if (systems[7] && systems[7].isUnlocked) entries.push("Without this paper I would never have been able to complete the project. 'A Multiplicative Calculus Approach to Solve Applied Nonlinear Models', Mathematics 2023 (mdpi.com/2297-8747/28/2/28).");
    return ui.createPopup({
        title: "Bibliography",
        content: ui.createScrollView({
            heightRequest: 420,
            content: uiMenuStack([
                uiHeading("Bibliography"),
                uiDivider(),
                uiCard([uiNoteLabel("things that actually helped me understand this stuff:\n\n" + entries.join("\n\n"))]),
            ]),
        }),
    });
};

var createBookMenu = () => ui.createPopup({
    isPeekable: true,
    title: "Notebook",
    content: uiMenuStack([
        uiHeading("Contents"),
        uiDivider(),
        ui.createFrame({
            cornerRadius: 10, hasShadow: false, heightRequest: 48,
            borderColor: uiAccent(), backgroundColor: Color.LIGHT_BACKGROUND,
            padding: new Thickness(10, 6, 10, 6), margin: new Thickness(0, 3, 0, 3),
            opacity: () => challengeUnlock && challengeUnlock.level > 0 ? 1 : 0.45,
            content: ui.createLatexLabel({
                horizontalTextAlignment: TextAlignment.CENTER,
                verticalTextAlignment: TextAlignment.CENTER,
                text: () => challengeUnlock && challengeUnlock.level > 0 ? "Assignments" : "Assignments - Locked",
            }),
            onTouched: (e) => {
                if (!e.type.isReleased() || !challengeUnlock || challengeUnlock.level == 0) return;
                createChallengeMenu().show();
            },
        }),
        uiMenuButton("Notes", () => createNotesMenu().show()),
        uiMenuButton("Formulae", () => createFormulaeMenu().show()),
        uiMenuButton("Automation settings", () => laplaceAutomationMenu.show()),
        uiMenuButton("Statistics", () => createStatsMenu().show()),
        uiMenuButton("Bibliography", () => createBibliographyMenu().show()),
        uiMenuButton("Cheat menu (test)", () => createCheatMenu().show()),
    ])
});

var challengeMenuButton = ui.createButton({
    text: "Assignments",
    horizontalOptions: LayoutOptions.FILL_AND_EXPAND,
    margin: new Thickness(5, 0, 5, 0),
    onClicked: () => {
        let challengeMenu = createChallengeMenu();
        challengeMenu.show();
    },
    column: 1,
});

var handInButton = ui.createButton({
    text: "Hand-In",
    horizontalOptions: LayoutOptions.FILL_AND_EXPAND,
    margin: new Thickness(5, 0, 5, 0),
    onClicked: () => { 
        let menu = challengeCompletionMenu();
        menu.show();
    },
    isVisible: () => activeSystemId != 0,
    column: 1,
    row: 0,
});


var startChallenge = (challengeId) => {
    currency.value = BigNumber.ZERO;
    laplaceCurrency.value = BigNumber.ZERO;
    systems[activeSystemId].processPublish();
    activeSystemId = challengeId;
    updateAvailability();
    theory.invalidatePrimaryEquation();
    theory.invalidateSecondaryEquation();
    theory.invalidateTertiaryEquation();
}

var laplaceAutomationMenu = ui.createPopup({
    isPeekable: true,
    title: "Automated Laplace Transform Settings",
    content: uiMenuStack([
        uiHeading("Automation"),
        uiCard([
           ui.createLatexLabel({
                text: "Time in $t$ domain"
            }),
            ui.createLatexLabel({
                text: () => Utils.getMath(tDomainTime + " \\text{ min}")
            }),
            tDomainSlider,
            ui.createLatexLabel({
                text: "Time in $s$ domain"
            }),
            ui.createLatexLabel({
                text: () => Utils.getMath(sDomainTime + " \\text{ min}")
            }),
            sDomainSlider,
            ui.createGrid({
                columnDefinitions: ["1*", "1*"],
                rowSpacing: 0,
                columnSpacing: 0,
                children: [
                    ui.createGrid({
                        row: 0, column: 0,
                        padding: new Thickness(0),
                        margin: new Thickness(0),
                        children: [
                            ui.createLabel({
                                row: 0, column: 0,
                                horizontalTextAlignment: TextAlignment.START,
                                verticalTextAlignment: TextAlignment.END,
                                text: "Automation Switch",
                            }),
                            ui.createGrid({
                                row: 1, column: 0,
                                children: [
                                    autoLaplaceToggle,
                                    ui.createFrame({
                                        padding: new Thickness(0),
                                        margin: new Thickness(0),
                                        opacity: 0.5,
                                        inputTransparent: true,
                                        backgroundColor: Color.LIGHT_BACKGROUND,
                                        borderColor: Color.LIGHT_BACKGROUND,
                                        isVisible: () => !automationEnabled,
                                    }),
                                ],
                            }),
                        ],
                    }),

                    ui.createGrid({
                        row: 0, column: 1,
                        padding: new Thickness(0),
                        margin: new Thickness(0),
                        children: [
                            ui.createLabel({
                                row: 0, column: 0,
                                horizontalTextAlignment: TextAlignment.END,
                                verticalTextAlignment: TextAlignment.END,
                                text: "Time until next swap",
                            }),
                            ui.createLabel({
                                row: 1, column: 0,
                                horizontalTextAlignment: TextAlignment.END,
                                verticalTextAlignment: TextAlignment.CENTER,
                                text: () => {
                                    if (!laplaceActive) {
                                        return `${getTimeString(timer)} / ${getTimeString(tDomainTime * 60)}`;
                                    } else {
                                        return `${getTimeString(timer)} / ${getTimeString(sDomainTime * 60)}`;
                                    }
                                },
                            }),
                        ],
                    }),
                    ui.createBox({
                        row: 0, column: 1,
                        margin: new Thickness(0),
                        opacity: 0.5,
                        color: Color.LIGHT_BACKGROUND,
                        isVisible: () => !automationEnabled,
                    }),
                ],
            }),
        ])
    ])
});

var createChallengePlayPopup = (parent, i) => {
    var challenge = systems[i];
    var isCompleted = challenge.maxRho >= challenge.goal || (i == 5 && convolutionAlpha < 0) || (i == 7 && a7Completions > 0);

    let menu;
    let grid = ui.createGrid({
        children: [
            ui.createButton({
                column: 0,
                text: "Yes",
                onClicked: () => {
                    if (theory.canPublish) {
                        theory.publish();
                    }
                    startChallenge(i);
                    parent.hide();
                    menu.hide();
                },
            }),
            ui.createButton({
                column: 1,
                text: "No",
                onClicked: () => {
                    menu.hide();
                },
            }),
        ]
    });

    let children = [];
    children.push(ui.createLatexLabel({
        text: `Starting an assignment will force-publish if possible or reset current publication.`,
        horizontalTextAlignment: TextAlignment.CENTER,
        margin: new Thickness(0, 0, 0, isCompleted ? 10 : 20),
    }));
    if (isCompleted) {
        let rewardsList = [];
        challenge.rewardsList().forEach(reward => {
            rewardsList.push(ui.createLatexLabel({
                text: reward,
                fontSize: 11,
            }));
        });
        children.push(ui.createLatexLabel({
            text: `Current rewards:`,
            horizontalTextAlignment: TextAlignment.CENTER,
        }));
        children.push(ui.createStackLayout({
            children: rewardsList,
            margin: new Thickness(0, 0, 0, 20),
        }));
    }
    children.push(ui.createLatexLabel({
        text: `Do you want to continue?`,
        horizontalTextAlignment: TextAlignment.CENTER,
        margin: new Thickness(0, 0, 0, 10),
    }));
    
    menu = ui.createPopup({
        title: `${challenge.name}`,
        content: uiMenuStack([uiCard(children), grid])
    });
    return menu;
};

var createChallengeMenu = () => {
    let buttons = [];
    for (let i = 1; i < systems.length; i++) {
        const index = i;
        buttons.push(ui.createFrame({
            cornerRadius: 10, hasShadow: false, heightRequest: 52,
            borderColor: uiAccent(), backgroundColor: Color.MEDIUM_BACKGROUND,
            padding: new Thickness(10, 6, 10, 6), margin: new Thickness(0, 3, 0, 3),
            content: ui.createLatexLabel({
                horizontalTextAlignment: TextAlignment.CENTER,
                verticalTextAlignment: TextAlignment.CENTER,
                text: () => {
                    let name = (index > 1 && !systems[index - 1].isUnlocked) ? "???" : systems[index].name;
                    if (!systems[index].isUnlocked) {
                        return name + " - Locked";
                    }
                    return name + (index == 5 ? " (" + getConvolutionCompletions() + "/10)" : index == 7 ? " (" + a7Completions + "/$\\infty$)" : "")
                        + (isChallengeCleared[index - 1] == 1 ? " - Completed" : "");
                }
            }),
            onTouched: (e) => {
                if (!e.type.isReleased()) return;
                if (systems[index].isUnlocked) {
                    menu.hide(); createChallengePlayPopup(menu, index).show();
                } else {
                    menu.hide();
                    ui.createPopup({
                        isPeekable: true,
                        title: (index > 1 && !systems[index - 1].isUnlocked) ? "???" : systems[index].name,
                        content: uiMenuStack([
                            uiHeading("Locked"),
                            uiCard([
                                ui.createLatexLabel({ text: "Unlock condition:" }),
                                ui.createLatexLabel({ text: () => Utils.getMath(systems[index].unlockConditionLatex()) }),
                            ])
                        ])
                    }).show();
                }
            },
        }));
    }

    let menu = ui.createPopup({
        isPeekable: true,
        title: "Assignments",
        content: uiMenuStack([uiHeading("Assignments"), uiDivider(), ...buttons])
    })

    return menu;
}

var isSystemCleared = (id) => {
    let system = systems[id];
    if (system && typeof system.isCleared === "function") return system.isCleared();
    if (id == 7) return system.pendingCompletions > 0;
    return system.maxRho >= system.goal;
};

var challengeCompletionMenu = () => {
    let menu = ui.createPopup({
        title: "Hand-In Assignment",
    })
    
    menu.content = uiMenuStack([
        uiHeading("Hand-In Assignment"),
        uiCard([
            ui.createGrid({
                columnDefinitions: ["20*", "15*", "auto"],
                children: [
                    ui.createLatexLabel({
                        text: Utils.getMath("\\text{Goal: }" + systems[activeSystemId].goal + " \\rho"),
                        row:0,
                        column:0,
                    }),
                    ui.createLatexLabel({
                        text: () => Utils.getMath("\\text{Current: }" + systems[activeSystemId].maxRho + " \\rho"),
                        row:1,
                        column:0,
                    }),
                    ui.createButton({
                        text: () => isSystemCleared(activeSystemId)? "Complete" : "Exit",
                        onClicked: () => {
                            if(isSystemCleared(activeSystemId)) {
                                isChallengeCleared[activeSystemId - 1] = 1;
                                // Assignment 5 is repeatable: each completion
                                // decreases the banked alpha by 0.1, minimum -1.
                                if(activeSystemId == 5 && convolutionAlpha > -1) {
                                    convolutionAlpha = Math.max(-1, Math.round((convolutionAlpha - 0.1) * 10) / 10);
                                }
                                // Assignment 7 is repeatable: handing in banks all
                                // pending tiers at once; A pays instantly, no gates.
                                if(activeSystemId == 7) {
                                    a7Completions += systems[7].pendingCompletions;
                                    systems[7].pendingCompletions = 0;
                                    systems[7].updateGoal();
                                    lastA7MainDex = getMainRhoDex();
                                }
                            }
                            bestMaxRhoDex[activeSystemId] = Math.max(bestMaxRhoDex[activeSystemId] || 0, systems[activeSystemId].maxRho.log10().toNumber());
                            startChallenge(0);
                            menu.hide();
                        },
                        row:2,
                        column:0, cornerRadius: 10, borderWidth: 1,
                        borderColor: uiAccent(), backgroundColor: Color.LIGHT_BACKGROUND,
                        heightRequest: 48
                    })
                ]
            })
        ])
    ]);
    return menu;
}

var getImageSize = (width) => {
    if(width >= 1080)
      return 72;
    if(width >= 720)
      return 54;
    if(width >= 360)
      return 36;
    return 30;
}

var alwaysShowRefundButtons = ()  => {
    return false;
}

var changeLaplace = (value, force = false) => {
    if (!force && laplaceActive === value) return;

    laplaceActive = value;
    laplaceButton.text = !value ? "Apply Laplace Transform" : "Invert Laplace Transform";
    timer = 0;
}

var canResetStage = () => activeSystemId != 0;
var resetStage = () => {
    changeLaplace(false, true);
    systems[activeSystemId].processPublish(); 
}

var getEquationOverlay = () => {
    return ui.createGrid({
      columnDefinitions: ["1*", "3*", "1*"],
      columnSpacing: 0,
      children: [
        ui.createFrame({
            row: 0,
            column: 0,
            margin: new Thickness(3),
            padding: new Thickness(3),
            widthRequest: getImageSize(ui.screenWidth) / 1.2,
            heightRequest: getImageSize(ui.screenWidth) / 1.2,
            horizontalOptions: LayoutOptions.START,
            verticalOptions: LayoutOptions.START,
            backgroundColor: Color.TRANSPARENT,
            borderColor: Color.TRANSPARENT,
            content: ui.createImage({
                source: () => activeSystemId == 6 ? ImageSource.INFO : activeSystemId == 0 ? ImageSource.BOOK : ImageSource.SETTINGS,
                aspect: Aspect.ASPECT_FIT, useTint: true,
            }),
            onTouched: (e) => {
                if (e.type.isReleased()) {
                    if (activeSystemId == 1){
                        systems[1].menu.show();
                    }
                    else if (activeSystemId == 6){
                        systems[6].menu.show();
                    }
                    else if (activeSystemId == 0){
                        createBookMenu().show();
                    }
                    else {
                        laplaceAutomationMenu.show();
                    }
                }
            },
            isVisible: () => activeSystemId == 0 || activeSystemId == 1 || activeSystemId == 6,
        }),
        ui.createFrame({
            isVisible: () => activeSystemId != 0,
            row: 0,
            column: 1,
            horizontalOptions: LayoutOptions.FILL_AND_EXPAND,
            verticalOptions: LayoutOptions.START,
            children: [
              ui.createProgressBar({
                progress: () => activeSystemId != 0 ? Math.min((systems[activeSystemId].maxRho.log10() / systems[activeSystemId].goal.log10()).toNumber(), 1) : 0
            }),
            ],
          }),
        ]
      })
}

var getCurrencyBarDelegate = () => {
    challengeMenuButton.isVisible = () => activeSystemId == 0 && challengeUnlock.level > 0;
    laplaceButton.isVisible = () => laplaceTransformUnlock.level > 0;
    currencyBar = ui.createGrid({
        margin: new Thickness(0, 3, 0, 0),
        rowDefinitions: ["auto", "auto", "auto", "auto", "auto"],
        children: [
            a7TickRow,
            ui.createStackLayout({
                row: 1,
                horizontalOptions: LayoutOptions.FILL_AND_EXPAND,
                orientation: StackOrientation.HORIZONTAL,
                children: [
                    currencyBarTau = ui.createLatexLabel({
                        fontSize: 11,
                        horizontalOptions: LayoutOptions.CENTER_AND_EXPAND,
                        text: () => theory.tau + `$${theory.latexSymbol}$`,
                    }),
                    currencyBarCurrency = ui.createLatexLabel({
                        fontSize: 11,
                        horizontalOptions: LayoutOptions.CENTER_AND_EXPAND,
                        text: () => currency.value.toString() + "$\\rho$",
                    }),
                    laplaceCurrencyBarCurrency = ui.createLatexLabel({
                        fontSize: 11,
                        horizontalOptions: LayoutOptions.CENTER_AND_EXPAND,
                        text: () => laplaceCurrency.value.toString() + "$\\Lambda$",
                        isVisible: () => laplaceTransformUnlock.level > 0
                    }),
                ]
            }),
            ui.createGrid({
                row: 2,
                columnDefinitions: ["*", "*", "*"],
                columnSpacing: 0,
                horizontalOptions: LayoutOptions.FILL_AND_EXPAND,
                children: [
                    laplaceButton,
                    handInButton,
                    cheatButton,
                ],
                isVisible: () => true,
            }),
            resonanceBar,
            ui.createFrame({
                row: 4,
                heightRequest: 2,
            })
        ]
    });
    return currencyBar;
}

init();
