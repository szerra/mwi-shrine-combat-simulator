import traditional from "./gear-zh.js?v=20261228-1";
import { changePlayer, describeSetup } from "./trial-setup.js?v=20261229-2";
import { skillTrials } from "./rotation-candidates.js?v=20261228-1";
import { supplyTrials } from "./supply-candidates.js?v=20261228-2";
import { crateTrials } from "./crate-candidates.js?v=20261228-2";
import { GEAR_SLOTS, listGear, withOffhand } from "./gear-candidates.js?v=20261228-2";
import { DEFAULT_GEAR_ROUNDS, runGear } from "./gear-runner.js?v=20261229-2";
import { skills, metricsFor, lowerBetter, combine, shortlist, diff, rankRows, payback, toCSV, requiredWins } from "./gear-analysis.js?v=20261229-2";

const el = id => document.getElementById(id);
const HOUR = 3.6e12;
const fmt = (n, d = 2) => Number.isFinite(n) ? n.toLocaleString("en-US", { maximumFractionDigits: d }) : "—";
const digits = k => ["hp", "mp", "cost", "profit", "xp", ...skills].includes(k) ? 0 : 3;
const percentage = key => key === "success" || key === "oom";
const signed = (n, d = 2) => (n > 0 ? "+" : "") + fmt(n, d);
function compact(n) {
    if (!Number.isFinite(n)) return "—";
    for (const [scale, suffix] of [[1e9,"B"], [1e6,"M"], [1e3,"K"]]) {
        if (Math.abs(n) >= scale) return fmt(n / scale, 2) + suffix;
    }
    return fmt(n, 3);
}
function node(tag, className, ...content) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    element.append(...content.filter(c => c != null));
    return element;
}
const div = (cls, ...body) => node("div", cls, ...body);
const sub = text => node("small", "ga-sub", text);
const label = (title, control) => node("label", "ga-field", node("span", "", title), control);
function button(id, text, action, cls = "ga-button", hint) {
    const b = node("button", cls, text);
    b.type = "button";
    if (id) b.id = id;
    if (hint) b.title = hint;
    b.onclick = action;
    return b;
}
function select(id, entries, value, onChange) {
    const input = node("select", "form-select form-select-sm");
    input.id = id;
    for (const [key, text] of entries) input.add(new Option(text, key, false, String(key) === String(value)));
    input.onchange = () => onChange(input.value);
    return input;
}
function check(text, checked, onChange, id = "") {
    const input = node("input", "form-check-input");
    input.type = "checkbox";
    if (id) input.id = id;
    input.checked = checked;
    input.setAttribute("aria-label", text);
    input.onchange = () => onChange(input.checked);
    return input;
}
function field(id, placeholder, value, onInput, numeric = false) {
    const input = node("input", "form-control form-control-sm");
    Object.assign(input, { type: numeric ? "text" : "search", id, placeholder, value, autocomplete: "off" });
    input.setAttribute("aria-label", placeholder);
    if (numeric) input.inputMode = "decimal";
    input.oninput = () => onInput(input.value);
    return input;
}
function table(headers, cls = "") {
    const body = node("tbody");
    const ths = headers.map(h => node("th", "", h));
    const grid = node("table", "ga-grid " + cls, node("thead", "", node("tr", "", ...ths)), body);
    return { body, grid };
}
function row(body, ...cells) {
    const tr = node("tr", "", ...cells.map(c => node("td", "", c)));
    body.append(tr);
    return tr;
}
function toggle(set, key, on) { if (on) set.add(key); else set.delete(key); }
const tone = n => n > 0 ? "ga-plus" : n < 0 ? "ga-minus" : "";
const primary = "ga-button ga-primary";
const empty = () => ({ selected: new Set(), goal: "dps", search: "", budget: "", drawer: null });
const hasResults = report => !!(report?.rows.length || report?.skipped.length);
const remaining = entries => entries.reduce((n, entry) => n + entry.skipped, 0);

export function initGearAdvisor({ i18n, items, combatDetails, economyPanel, capture, apply, abilities, makeConsumable }) {
    const modal = el("gearAdvisor"), content = el("gearContent"), footer = el("gearFooter");
    const t = (key, values) => i18n.t("common:gear." + key, values);
    const h = key => i18n.t("common:history." + key);
    const data = { items, abilities, makeConsumable, combatDetails };
    const categories = {gear:true, skill:false, food:false, coffee:false};
    const translate = id => {
        const group = id.split("/")[1];
        const prefix = { items:"itemNames", abilities:"abilityNames", skills:"skillNames", actions:"actionNames",
            monsters:"monsterNames",combat_trigger_dependencies:"combatTriggerDependencyNames",
            combat_trigger_conditions:"combatTriggerConditionNames",combat_trigger_comparators:"combatTriggerComparatorNames",
            combat_styles:"combatStyleNames",damage_types:"damageTypeNames" }[group];
        if (i18n.language?.startsWith("zh") && traditional[id]) return traditional[id];
        return i18n.t(prefix+"."+id, { defaultValue:items[id]?.name ?? abilities[id]?.name ?? id.split("/").pop() });
    };
    const skill = key => translate("/skills/"+key);
    const metric = k => ["mana","restored"].includes(k) ? t(k) : skills.includes(k) ? skill(k) + " " + h("skillSuffix") : h(k);
    const metrics = () => [...metricsFor(mode),"mana","casts","oom","restored"];
    const name = id => el(id + "-tab")?.textContent.trim() || id;
    const equipment = piece => piece ? translate(piece.hrid) + " +" + piece.enhancementLevel : t("empty");
    const slotLabel = c => t(c.setup?.[c.slot + "Crate"] ? c.slot + "Crate" : c.slot);
    function pieces(c, side, full=false) {
        if (c.parts) return c.parts.map(p=>pieces(p,side,full)).join(" ／ ");
        if (c.adjustments) return c.adjustments.map(d=>{
            const trigger = side==="before" ? d.oldTrigger : d.trigger;
            return d.slot+" "+d[side]+(trigger && (full || d.before===d.after) ? " · "+trigger : "");
        }).join(" ／ ");
        return c.changes.filter(x => x[side]).map(x => equipment(x[side])).join(" ＋ ") || t("empty");
    }
    function titleFor(c) {
        if (c.parts) return t("groupTitle")+" · "+c.parts.map(slotLabel).join(" / ");
        if (!c.adjustments) return pieces(c,"after");
        const strategy = c.strategy && c.strategy!=="swap" ? t(c.strategy)+" · " : "";
        return strategy + pieces(c,"after");
    }
    const description = (c,full=false) => pieces(c,"before",full)+" → "+(full ? pieces(c,"after",true) : titleFor(c));
    const swap = (p,c) => changePlayer(p,c,items);
    const twoHand = () => !!target().equipment["/equipment_types/two_hand"];
    const options = { slot:"all", level:"same", style:"same", wearable:true, includeEnhance:true };
    const filters = { hours: 6, rounds: DEFAULT_GEAR_ROUNDS, quick:true, offhand:"", search:"", total:"" };
    let request, batch, playerId, mode, context, signature, report, view, controller, undo, available = [];
    let chosen = new Set(), results = empty();
    const target = () => request.players.find(p => p.hrid === playerId);
    const selected = () => available.filter(c => chosen.has(c.key));
    const currentBudget = () => results.budget === "" ? null : Number(results.budget) * 1e6;
    const ranked = () => rankRows(report.base, report.rows, results.goal, currentBudget());
    function message(text = "", error = false) {
        const box = el("gearMessage");
        box.hidden = !text;
        box.textContent = text;
        box.className = error ? "ga-warning" : "";
    }
    function changeView(next) {
        view = next;
        message();
        content.parentElement.scrollTop = 0;
        el("gearSettings").disabled = next === "running";
    }
    function show() {
        try {
            const snapshot = capture();
            request = snapshot.request;
            batch = snapshot.batch;
            mode = request.labyrinth ? "maze" : snapshot.mode === "dungeon" ? "dungeon" : "regular";
            const area = el(mode === "maze" ? "selectLabyrinth" : mode === "dungeon" ? "selectDungeon" : "selectZone");
            context = translate(area.value) + " · " + (request.labyrinth
                ? "Lv." + request.labyrinth.roomLevel : "T" + request.zone.difficultyTier);
            if (!area.value || (request.labyrinth && !el("inputRoomLevel").checkValidity())) throw Error(t("invalid"));
            const team = request.players.map(p => name(p.hrid));
            el("gearContext").replaceChildren(node("strong", "", context), sub(team.join(" · ")));
            const key = JSON.stringify([request, team, batch, snapshot.active, i18n.language]);
            if (key !== signature) {
                signature = key;
                report = null;
                results = empty();
                filters.hours = Math.min(6,Math.max(1,Math.round(request.simulationTimeLimit / HOUR) || 6));
                playerId = request.players.some(p => p.hrid === snapshot.active) ? snapshot.active : request.players[0].hrid;
                filters.search = filters.total = filters.offhand = "";
                options.slot = "all";
                rebuild();
            }
            if (batch) {
                changeView("setup");
                content.replaceChildren(div("ga-empty", t("batch")));
                footer.replaceChildren(button("", t("settings"), openSettings, primary));
            } else if (hasResults(report) && view === "report") showReport();
            else setup();
        } catch (err) {
            console.error(err);
            signature = null;
            changeView("setup");
            content.replaceChildren(div("ga-empty", t("invalid")));
            footer.replaceChildren(button("", t("settings"), openSettings));
        }
        bootstrap.Modal.getOrCreateInstance(modal).show();
    }
    function openSettings() {
        if (controller) return;
        bootstrap.Modal.getInstance(modal).hide();
        el("buttonSimulationSetup").click();
    }
    function entry(optimize, inSettings) {
        if (inSettings) bootstrap.Modal.getInstance(el("startSimulationModal"))?.hide();
        if (optimize || !categories.gear) {
            Object.assign(categories,{gear:!optimize,skill:optimize,food:optimize,coffee:optimize});
            view = "setup";
            filters.search = "";
            if (signature) rebuild();
        }
        show();
    }
    el("buttonGearAdvisor").onclick = () => entry(false,false);
    el("buttonGearSetup").onclick = () => entry(false,true);
    el("buttonOptimizeResult").onclick = () => entry(true,false);
    el("buttonOptimizeSetup").onclick = () => entry(true,true);
    modal.addEventListener("hide.bs.modal", () => controller?.abort());
    function quick(list) {
        const count = new Map();
        return list.filter(c => {
            const n = count.get(c.slot) || 0;
            count.set(c.slot,n + 1);
            return !!c.setup || n < 3;
        });
    }
    function matches(c, text) {
        const q = text.trim().toLowerCase();
        if (c.parts) return c.parts.some(p=>matches(p,text));
        return !q || [slotLabel(c),c.setup && pieces(c,"after",true), ...c.changes.flatMap(({after}) => after
            ? [equipment(after), items[after.hrid]?.name,i18n.t("itemNames."+after.hrid),after.hrid] : [])]
            .some(s => s?.toLowerCase().includes(q));
    }
    function requirement(c) {
        if (c.adjustments) {
            const same = c.adjustments.every(a=>a.before===a.after);
            const label = c.kind === "skill" ? (same ? "trigger" : "order") :
                request.labyrinth ? "inMaze" : c.strategy || "swap";
            return div("ga-req",t(label));
        }
        const labels = c.requirements.map(r => (r.skillHrid === "/skills/total_level"
            ? t("totalLevel") : skill(r.skillHrid.split("/").pop())) + " " + r.level);
        const disabled = Object.entries(c.inactive).filter(([,n]) => n).map(([k,n]) => t(k) + " × " + n);
        const notes = [c.unmet && t("unmet"), c.unknownTotal && t("unknown"),
            disabled.length && t("loss") + " · " + disabled.join(", ")].filter(Boolean);
        return div("ga-req", labels.join(" · ") || "—", notes.length ? div("ga-caution",notes.join(" / ")) : null);
    }
    function rebuild() {
        options.totalLevel = Number(filters.total) || undefined;
        options.keepSupplies = categories.food || categories.coffee;
        let list = categories.gear ? listGear(target(), items, options) : [];
        const one = list.find(c => c.changes[0].slot === "main_hand");
        const pairs = one && twoHand() ? withOffhand(target(),items,one,options) : [];
        filters.pairs = pairs.map(c => c.changes.find(d => d.slot === "off_hand").after);
        if (!filters.pairs.some(x => x.hrid === filters.offhand)) filters.offhand = "";
        if (filters.offhand) {
            list = list.map(c => c.changes[0].slot !== "main_hand" ? c :
                withOffhand(target(),items,c,options).find(p => p.changes.some(d => d.after?.hrid === filters.offhand)) ?? c);
        }
        const alternatives = categories.skill ? skillTrials(target(),data) : [];
        filters.noSkill = categories.skill && !alternatives.length;
        for (const kind of ["food","coffee"]) {
            if (categories[kind]) alternatives.push(...(request.labyrinth ?
                crateTrials(request.labyrinth,kind) : supplyTrials(target(),data,kind)));
        }
        for (const c of alternatives) c.adjustments = describeSetup(c,target(),request.labyrinth,translate,t);
        available = [...alternatives.filter(c=>c.adjustments.length), ...list];
        choose("quick");
    }
    function choose(method) {
        const filtered = available.filter(c => matches(c,filters.search));
        const rows = method === "all" ? filtered : method === "quick" ? quick(filtered) : [];
        chosen = new Set(rows.map(c => c.key));
    }
    function setup() {
        changeView("setup");
        const rebuildUI = () => { rebuild(); setup(); };
        const setOption = key => value => { options[key] = value; rebuildUI(); };
        const configure = (k, choices) => label(t(k),select("gear" + k, choices.map(n=>[n,n]),filters[k],
            v => { filters[k] = Number(v); setupFooter(); }));
        const toggleFilter = (k, checked, fn) => node("label","ga-check",check(t(k),checked,fn,"gear" + k),t(k));
        const scope = div("ga-scope",node("b","",t("scope")),...Object.keys(categories).map(k=>{
            const id = request.labyrinth && ["food","coffee"].includes(k) ? k+"Crate" : k;
            return node("label","ga-check",check(t(id),categories[k],on=>{
                categories[k]=on;
                filters.search="";
                rebuildUI();
            },"gearToggle-"+k),t(id));
        }));
        const controls = div("ga-filters",
            label(t("member"),select("gearMember",request.players.map(p=>[p.hrid,name(p.hrid)]),playerId,v=>{
                playerId = v;
                filters.total = filters.offhand = "";
                rebuildUI();
            })),
            label(t("newGoal"),select("gearPriority",metricsFor(mode).map(k=>[k,metric(k)]),results.goal,v=>{results.goal=v;})),
            ...(categories.gear ? [label(t("slot"),select("gearSlot", ["all",...GEAR_SLOTS].map(s=>[s,t(s)]),options.slot,setOption("slot"))),
            label(t("enhancement"),select("gearLevel",[["same",t("same")],...Array.from({length:21},(_,i)=>[i,"+"+i])],
                options.level,setOption("level"))),
            filters.pairs.length ? label(t("offhand"),select("gearOffhand",[["",t("none")],
                ...filters.pairs.map(i=>[i.hrid,equipment(i)])],filters.offhand,v=>{filters.offhand=v;rebuildUI();})) : null,
            toggleFilter("up",options.includeEnhance,setOption("includeEnhance")),
            toggleFilter("style",options.style==="same",v=>setOption("style")(v?"same":"all")),
            toggleFilter("wearable",options.wearable,setOption("wearable")),
            label(t("total"),field("gearTotal","—",filters.total,v=>{
                filters.total=v.replace(/\D/g,"").slice(0,5);
                el("gearTotal").value=filters.total;
                rebuild();
                setupList();
            },true))] : []),
            div("ga-time",configure("hours",[...new Set([1,3,6,12,24,48,100,250,500,1000,filters.hours])].sort((a,b)=>a-b)),configure("rounds",[1,3,5,10,20])),
            div("ga-screening",toggleFilter("quickFilter",filters.quick,v=>{filters.quick=v;setupFooter();}),sub("")),
            categories.gear ? sub(t("sameRule")+" "+t("styleChange")) : null,
            categories.skill||categories.food||categories.coffee ? sub(t(request.labyrinth?"mazeHint":"setupHint")) : null);
        const pick = (id,key) => button("gear"+id,t(key),()=>{choose(id);setupList();},"ga-button",id==="quick"?t("pickHint"):"");
        const toolbar = div("ga-tools", field("gearSearch", t("search"),filters.search,v=>{
            filters.search=v;
            choose(v.trim()?"all":"quick");
            setupList();
        }),pick("quick","pick"),pick("all","selectAll"),pick("none","clear"));
        const pane = div("ga-catalog",node("h6","",t("plan")),sub(t("trial")),toolbar,div("ga-scroll"),sub(t("pickHint")));
        content.replaceChildren(scope,div("ga-layout",controls,pane));
        if (filters.noSkill) message(t("noskill"));
        setupList();
    }
    function setupList() {
        const wrap = content.querySelector(".ga-scroll");
        const list = available.filter(c=>matches(c,filters.search));
        const {grid,body} = table(["",t("kind"),t("before"),t("item"),t("need")],"ga-options");
        for (const c of list) {
            const box = check(description(c),chosen.has(c.key),on=>{ toggle(chosen,c.key,on); tr.classList.toggle("ga-chosen",on); setupFooter(); });
            const tr = row(body,box,slotLabel(c),pieces(c,"before"),node("strong","",pieces(c,"after")),requirement(c));
            tr.classList.toggle("ga-chosen",box.checked);
            tr.onclick=e=>{if(e.target!==box)box.click();};
        }
        const emptyKey = !Object.values(categories).some(Boolean) ? "scopeEmpty" :
            categories.gear && twoHand() && options.slot === "off_hand" ? "noOffhand" : "emptyList";
        wrap.replaceChildren(list.length?grid:div("ga-empty",t(emptyKey)));
        wrap.scrollTop = 0;
        setupFooter();
    }
    function setupFooter() {
        const needed = requiredWins(filters.rounds);
        const quick = el("gearquickFilter");
        quick.disabled = !needed;
        quick.checked = !!needed && filters.quick;
        content.querySelector(".ga-screening small").textContent = !needed ? t("quickPreview") :
            quick.checked ? t("quickHint",{ rounds:filters.rounds, needed, misses:filters.rounds-needed+1 }) : t("fullHint");
        const run = button("gearRun", t("run"), () => launch(selected(),filters.hours,filters.rounds),primary);
        run.disabled = !chosen.size;
        const count = (chosen.size + 1) * filters.rounds;
        footer.replaceChildren(div("ga-grow",node("strong","",t("selected")+" "+chosen.size+" / "+available.length),
            sub(t("base")+" + "+chosen.size+" · "+(quick.checked?t("atMost")+" ":"")+count+" "+t("trials")+" × "+filters.hours+" h")));
        if (undo) footer.append(undoButton());
        if (hasResults(report)) footer.append(button("gearLast",t("view"),showReport));
        footer.append(run);
    }

    // Keep the previous report until at least one option finishes or is screened out.
    async function launch(candidates,hours,rounds,{ combineSet=false, retest=false, resume }={}) {
        if (controller || !candidates.length) return;
        const append = combineSet || !!resume;
        const quickGoal = !append && !retest && filters.quick && requiredWins(rounds) ? results.goal : null;
        const job = controller = new AbortController();
        changeView("running");
        const text = node("h5","",t("prices"));
        const bar = node("progress","");
        const status = div("ga-count");
        const preview = div("ga-live");
        const total = resume ? remaining(resume) : (candidates.length + 1) * rounds;
        bar.max = total;
        bar.value = 0;
        const started = performance.now();
        const id = append ? report.id : playerId;
        const seedOffset = append ? report.seedOffset : retest ? report.seedOffset + report.rounds : 0;
        const next = { id, hours, rounds, seedOffset, rows:[], base:resume ? report.base : null, market:null,
            stopped:false, total:candidates.length, unused:0, quickGoal, skipped:[] };
        const completed = new Set();
        let saved = 0;
        const showBaseline = () => {
            text.textContent = t("working");
            preview.replaceChildren(div("",t("base")+" · "+fmt(next.base.stats.dps)+" DPS · "+fmt(next.base.stats.xp,0)+" "+metric("xp")));
        };
        const showTrial = (candidate, detail) => {
            preview.insertBefore(div("",pieces(candidate,"after"),detail),preview.children[1] ?? null);
            if (preview.childElementCount>5) preview.lastChild.remove();
        };
        const halt = () => job.abort();
        content.replaceChildren(div("ga-progress",text,bar,status,preview,sub(t("noise"))));
        footer.replaceChildren(div("ga-grow",name(id)+" · "+context+" · "+hours+" h × "+rounds),button("gearStop",t("stop"),halt,"ga-button ga-stop"));
        let failure;
        try {
            if (!append) {
                await Promise.race([economyPanel.fetchPrices(), new Promise(resolve =>
                    job.signal.addEventListener("abort",resolve,{ once:true }))]);
                job.signal.throwIfAborted();
            }
            next.market = append ? report.market : economyPanel.snapshot();
            if (resume) showBaseline();
            else text.textContent = t("baselineRun");
            await runGear({
                request:{ ...request, simulationTimeLimit:hours * HOUR }, playerId:id, candidates,
                swap,combatDetails,economy:next.market.evaluate,rounds,seedOffset,quickGoal,resume,signal:job.signal,
                onProgress({done,total}) {
                    bar.value = done;
                    const seconds = (performance.now()-started)/1000;
                    status.textContent = (saved ? t("quickProgress",{ ran:done-saved, saved }) : done+" / "+total)
                        +" · "+Math.floor(done*100/total)+"% · "+fmt(seconds,1)+" s";
                },
                onSkip(entry) {
                    next.skipped.push(entry);
                    saved += entry.skipped;
                    showTrial(entry.candidate,sub(t("early")+" · "+entry.completed+"/"+rounds));
                },
                onResult(r) {
                    if (!r.candidate) {
                        next.base = r;
                        showBaseline();
                        return;
                    }
                    if (r.candidate.requiresUse?.some(id => !(r.usage[id] > 0))) {
                        if (resume) completed.add(r.candidate);
                        next.unused++;
                        return;
                    }
                    r.quote = next.market.quote(r.candidate);
                    next.rows.push(r);
                    if (resume) completed.add(r.candidate);
                    const delta = diff(next.base.stats.dps,r.stats.dps);
                    showTrial(r.candidate,node("strong",tone(delta?.delta),signed(delta?.delta)+" DPS"));
                },
            });
        } catch (err) {
            next.stopped = true;
            if (!job.signal.aborted) {
                console.error(err);
                failure = t("error")+" "+(err?.message || "");
            }
        } finally {
            controller = null;
        }
        if (resume) {
            // An interrupted completion leaves every unfinished option available.
            report.skipped = report.skipped.filter(s=>!completed.has(s.candidate));
            report.rows.push(...next.rows);
            report.unused += next.unused;
            results.drawer = null;
            results.search = "";
        } else if (hasResults(next)) {
            if (append) {
                report.rows.push(...next.rows);
                report.total++;
                results.selected.clear();
                results.search = "";
                results.drawer = next.rows[0].candidate.key;
            } else {
                report = next;
                results = {...empty(),goal:results.goal};
            }
        }
        if (hasResults(next) || append) showReport();
        else setup();
        if (failure) message(failure,true);
        else if (next.stopped) message(t("stopped"));
        else if (next.unused && !hasResults(next)) message(t("unusedCoffee"));
    }
    function deltaText(key, before, after, abbreviated=false) {
        const value = diff(before,after);
        if (!value) return "—";
        const n = value.delta;
        const d = Math.abs(n)>0 && Math.abs(n)<1 ? 3 : digits(key);
        if (percentage(key)) return signed(n,d)+" "+t("points");
        return abbreviated && Math.abs(n)>=1000 ? (n>0?"+":"")+compact(n) : signed(n,d);
    }
    function deltaNode(key, stats, abbreviated=false) {
        const before = report.base.stats[key], after = stats[key];
        const value = diff(before, after);
        const text = deltaText(key,before,after,abbreviated);
        const cls = value && !["mana","casts"].includes(key) ? tone(value.delta * (lowerBetter.has(key)?-1:1)) : "";
        const result = node("strong",cls,text);
        result.title = fmt(before,digits(key))+" → "+fmt(after,digits(key));
        if (abbreviated && Number.isFinite(value?.percent) && !percentage(key))
            result.append(node("small","ga-percent",signed(value.percent)+"%"));
        return result;
    }
    function advice(row) {
        return row.wins == null ? "—" : row.wins+" / "+report.rounds;
    }
    function selectedRows() {
        return report.rows.filter(r=>results.selected.has(r.candidate.key));
    }
    function screeningReport() {
        const entries = report.skipped;
        if (!entries.length) return null;
        const resume = rows => {
            if (!signature) return message(t("recheck"),true);
            launch(rows.map(row=>row.candidate),report.hours,report.rounds,{resume:rows});
        };
        const list = div("ga-screen-list");
        const details = node("details","ga-screen-details",
            node("summary","",t("quickSummary",{ goal:metric(report.quickGoal), options:entries.length, saved:remaining(entries) })),
            sub(t("quickNote")),list);
        const populate = () => {
            if (!details.open || list.childElementCount) return;
            for (const entry of entries) {
                list.append(div("ga-controls",div("ga-grow",description(entry.candidate),
                    sub(t("quickRow",{ ran:entry.completed, rounds:report.rounds, misses:entry.missed }))),
                    button("",t("resumeOne",{ remaining:entry.skipped }),()=>resume([entry]))));
            }
        };
        details.ontoggle = populate;
        details.open = !report.rows.length;
        populate();
        return div("ga-screen-report",div("ga-controls",details,
            button("gearResumeAll",t("resumeAll",{remaining:remaining(entries)}),()=>resume(entries))),
            sub(t("partialGoal")));
    }
    function showReport() {
        changeView("report");
        if (report.stopped) message(t("stopped"));
        const search = field("gearFilter",t("filterResult"),results.search,s=>{
            results.search=s;
            renderRows();
        });
        const budget = field("gearBudget",t("unlimited"),results.budget,v=>{
            results.budget = v.replace(/[^\d.]/g,"").replace(/(\..*)\./,"$1").slice(0,12);
            if (results.budget === ".") results.budget="0.";
            budget.value = results.budget;
            results.selected.clear();
            renderRows();
        },true);
        const goal = select("gearGoal",metricsFor(mode).map(k=>[k,metric(k)]),results.goal,k=>{
            results.goal=k;
            results.drawer=null;
            message();
            renderRows();
        });
        const toolbar = div("ga-controls",
            div("ga-grow",node("strong","",name(report.id)+" · "+report.hours+" h × "+report.rounds+" "+(report.rounds===1 && i18n.language.startsWith("en") ? "round" : t("round"))),
                sub(t("tried")+" "+(report.rows.length+report.unused+report.skipped.length)+" / "+report.total)),
            label(t("goal"),goal), label(t("budget"),budget), search,
            button("gearExport",t("export"),exportReport));
        const scroll = div("ga-scroll ga-list");
        const banner = div("ga-summary");
        const {basis} = report.market;
        const market = i18n.t("common:economy."+basis.state)
            + (basis.quoteTime ? " · "+new Date(basis.quoteTime).toLocaleString() : "")
            + (basis.custom ? " · "+i18n.t("common:economy.custom") : "");
        const hasGear = report.rows.some(r=>r.candidate.changes.length) || report.skipped.some(r=>r.candidate.changes.length);
        const notes = div("ga-notes",sub(t("noise")),mode==="maze"?null:sub(t(hasGear?"priceHint":"supplyHint")),mode==="maze"&&!hasGear?null:sub(market));
        if (!hasGear) toolbar.querySelector("#gearBudget").parentElement.hidden=true;
        if (mode==="maze") notes.append(sub(t("mazeSupplyHint")));
        if (report.unused) notes.append(sub(t("unusedCoffee")+" × "+report.unused));
        content.replaceChildren(div("ga-report",toolbar,screeningReport(),banner,div("ga-rowhelp",t("sort")+" "+t("detailHint")),scroll,notes));
        renderRows();
    }
    function renderRows() {
        const goal = results.goal, all = ranked();
        const shown = all.filter(r=>matches(r.candidate,results.search));
        if (!shown.length) results.drawer=null;
        const top = shown.find(r=>r.verdict==="stable" && !r.candidate.unmet);
        const leader = top ?? shown[0];
        const header = content.querySelector(".ga-summary");
        const box = content.querySelector(".ga-list");
        const caution = content.querySelector(".ga-screen-report > small");
        if (caution) caution.hidden = goal === report.quickGoal;
        el("gearExport").disabled = !shown.length;
        content.querySelector(".ga-rowhelp").hidden = !shown.length;
        box.hidden = !shown.length;
        if (!leader) {
            const emptyKey = report.rows.length ? (all.length?"emptyList":"noBudget") :
                report.skipped.length ? "noFullResults" : "unusedCoffee";
            header.replaceChildren(div("ga-winner",t(emptyKey)));
            box.replaceChildren();
            reportFooter();
            return;
        }
        const before = report.base.stats[goal];
        const partial = report.skipped.length && goal !== report.quickGoal;
        const fallback = leader.gain == null ? t("missing") : report.rounds < 5 ? t("previewHint") : t(partial?"partialKeep":"keep");
        const summary = div("ga-winner",sub(top ? t(partial?"partialBest":"recommend")+" · "+slotLabel(top.candidate) : t("base")),
            node("strong","",top ? (top.candidate.parts ? titleFor(top.candidate) : top.candidate.setup ? titleFor(top.candidate) : description(top.candidate)) : fallback));
        const unit = goal==="success"?"%":"";
        header.replaceChildren(summary, div("",sub(t("base")+" · "+metric(goal)),node("b","",fmt(before,digits(goal))+unit)));
        if (top) {
            header.append(div("",sub(t("after")),node("b","",fmt(top.stats[goal],digits(goal))+unit)),
                div("",sub(t("delta")),deltaNode(goal,top.stats,true)),
                div("",sub(t("wins")),node("b","",advice(top))));
            if (top.candidate.unknownTotal) summary.append(sub(t("unknown")));
        }
        const keys = [...new Set([goal,"dps",mode==="maze"?"success":"profit","xp","deaths",
            mode==="dungeon"?"clears":mode==="maze"?"attempts":"teamDps"])];
        const cols = keys.map(k=>button("",metric(k),()=>{
            el("gearGoal").value=k;
            el("gearGoal").onchange();
        },"ga-sort"+(goal===k?" ga-active":"")));
        const showGear = shown.some(r=>r.candidate.changes.length);
        const {grid,body} = table(["",t("changes"),...cols,t("wins"),...(showGear?[t("compareCosts")]:[])],"ga-ranking");
        const fragment = document.createDocumentFragment();
        let toOpen;
        for (const [index,r] of shown.entries()) {
            const c = r.candidate;
            const box = check(description(c),results.selected.has(c.key),on=>{
                toggle(results.selected,c.key,on);
                tr.classList.toggle("ga-chosen",on);
                reportFooter();
            });
            const title = button("",titleFor(c),()=>toggleDetail(tr,r),"ga-link",t("detail"));
            title.setAttribute("aria-expanded","false");
            const subtitle = c.parts ? t("combo")+" × "+c.parts.length : slotLabel(c)+" · "+pieces(c,"before");
            const note = c.unmet ? t("unmet") : t(r.verdict) + (c.unknownTotal ? " · "+t("unknown") : "");
            const card = div("ga-swap",sub((index+1)+" · "+subtitle),title,sub(note));
            const value = node("span","",c.changes.length ? compact(r.quote.cost) : "—");
            value.title = fmt(r.quote.cost,0);
            const tr = row(body,box,card,...keys.map(k=>deltaNode(k,r.stats,true)),advice(r),...(showGear?[value]:[]));
            tr.classList.toggle("ga-chosen",box.checked);
            tr.classList.toggle("ga-set",!!c.parts);
            tr.onclick=e=>{if (!e.target.closest("button,input")) toggleDetail(tr,r);};
            if (results.drawer===c.key) toOpen=[tr,r];
        }
        fragment.append(grid);
        box.replaceChildren(fragment);
        box.scrollTop=0;
        reportFooter();
        if (toOpen) toggleDetail(...toOpen);
    }
    function reportFooter() {
        const test = selectedRows().map(r=>r.candidate);
        const auto = button("gearAuto",t("auto"),()=>{
            const best = shortlist(ranked().filter(r=>matches(r.candidate,results.search)),currentBudget());
            if (!best.length) return message(t(report.skipped.length && results.goal !== report.quickGoal ?
                "partialGoal" : report.rounds < 5 ? "previewHint" : "keep"));
            message();
            results.selected = new Set(best.map(c=>c.key));
            results.drawer=null;
            renderRows();
        },"ga-button",t("autoHint"));
        auto.disabled = !report.rows.length;
        const merge = button("gearCombine",t("combine"),()=>{
            const set = combine(test);
            if (!set) return message(t("conflict"),true);
            const budget = currentBudget(), quote = report.market.quote(set);
            if (budget!=null && (quote.cost==null || quote.cost>budget)) return message(t("budgetBig"),true);
            if (report.rows.some(r=>r.candidate.key===set.key)) {
                results.drawer=set.key;
                results.search="";
                showReport();
            } else launch([set],report.hours,report.rounds,{combineSet:true});
        },primary);
        merge.disabled = test.length < 2;
        const retest = button("gearRetest",t("retest"),()=>{
            if (playerId!==report.id) { playerId=report.id; filters.total=""; rebuild(); }
            launch(test,Math.max(report.hours,24),Math.max(report.rounds,5),{retest:true});
        },"ga-button",t("retestHint"));
        retest.disabled = !test.length;
        const reset = button("gearReset",t("clear"),()=>{results.selected.clear();renderRows();});
        footer.replaceChildren(button("gearEdit",t("edit"),signature ? setup : show));
        if (undo) footer.append(undoButton());
        footer.append(div("ga-grow",t("selected")+" "+test.length));
        if (test.length) footer.append(reset);
        footer.append(auto,retest,merge);
    }

    function undoButton() {
        return button("gearUndo",t("undo"),()=>{
            if (name(undo.id)!==undo.name || !apply(undo.id,undo.candidate,null,undo.restore)) return message(t("stale"),true);
            undo=null;
            signature=null;
            show();
            message(t("undone"));
        });
    }
    function applyChange(c) {
        if (!signature) return message(t("recheck"),true);
        const original=request.players.find(p=>p.hrid===report.id);
        const restore=apply(report.id,c,original);
        if (!restore) return message(t("stale"),true);
        undo = { id:report.id, name:name(report.id), candidate:c, restore };
        signature=null;
        message(t("applied")+" "+name(report.id));
        reportFooter();
    }
    function toggleDetail(tr, r) {
        const previous = content.querySelector(".ga-detail");
        const close = previous && previous.previousElementSibling === tr;
        if (previous) {
            previous.previousElementSibling.querySelector(".ga-link").setAttribute("aria-expanded","false");
            previous.remove();
        }
        results.drawer = close ? null : r.candidate.key;
        if (close) return;
        tr.querySelector(".ga-link").setAttribute("aria-expanded","true");
        const c = r.candidate, quote = r.quote;
        const hours = payback(report.base,r);
        const actions = div("ga-tools",div("ga-grow",node("b","",c.setup?titleFor(c):description(c)),c.parts?null:requirement(c)),
            button("gearApply",t("apply"),()=>applyChange(c),primary),
            button("",t("close"),()=>toggleDetail(tr,r)));
        const quotes = div("ga-prices",...[["buy",fmt(quote.cost,0)],["sell",fmt(quote.resale,0)],
            ["net",fmt(quote.net,0)],["payback",hours==null?"—":fmt(hours,1)+" h"]]
            .map(([k,v])=>div("",sub(t(k)),node("b","",v))));
        const stats = table([t("metric"),t("before"),t("after"),t("delta"),t("gain")]);
        for (const k of metrics()) {
            const a = report.base.stats[k], b = r.stats[k], pct = diff(a,b)?.percent;
            const unit = percentage(k) ? "%" : "";
            const text = n=>Number.isFinite(n)?fmt(n,digits(k))+unit:"—";
            row(stats.body,metric(k),text(a),text(b),deltaNode(k,r.stats),
                Number.isFinite(pct) && !percentage(k) ? signed(pct)+"%" : "—");
        }
        const range = r.range ? t("range")+" · "+metric(results.goal)+"  "+
            r.range.map(v=>signed(v,3)).join(" ～ ")+"  ·  "+t("wins")+" "+r.wins+"/"+report.rounds : "";
        const adjustments = (c.parts ?? [c]).flatMap(p=>p.adjustments ?? []);
        const timing = table([t("triggerDetails"),t("before"),t("after")]);
        if (c.parts) for (const part of c.parts.filter(p=>p.changes.length))
            row(timing.body,slotLabel(part),pieces(part,"before"),div("",pieces(part,"after"),requirement(part)));
        for (const d of adjustments) row(timing.body,d.slot,div("",d.before,sub(d.oldTrigger)),div("",d.after,sub(d.trigger)));
        const usage = table([t("usage"),t("before"),t("after"),t("delta")]);
        const used = new Set([...Object.keys(report.base.usage),...Object.keys(r.usage)]);
        for (const key of used) {
            const a = report.base.usage[key] ?? 0, b = r.usage[key] ?? 0;
            row(usage.body,translate(key),fmt(a,3),fmt(b,3),signed(b-a,3));
        }
        const details = div("ga-data",actions,
            adjustments.length || c.parts ? div("ga-scroll ga-timing",timing.grid) : null,
            c.changes.length ? quotes : null,div("ga-sub",range),
            div("ga-breakdown",div("ga-scroll",stats.grid),
                div("ga-scroll",used.size ? usage.grid : null,c.changes.length ? statTable(c) : null,c.changes.length ? sub(t("permanent")) : null)));
        const cell = node("td","",details);
        cell.colSpan = tr.cells.length;
        tr.after(node("tr","ga-detail",cell));
        const scroller = tr.closest(".ga-list");
        scroller.scrollTop += tr.getBoundingClientRect().top - scroller.getBoundingClientRect().top -
            tr.closest("table").tHead.getBoundingClientRect().height;
    }
    function statTable(c) {
        const original = request.players.find(p=>p.hrid===report.id);
        const a = combatDetails(original), b = combatDetails(swap(original,c));
        const section = table([t("stat"),t("before"),t("after"),t("delta")]);
        const names = new Set();
        // Use the simulator's visible labels and the same scales as its stat panel.
        for (const element of document.querySelectorAll('[id^="combatStat_"]')) {
            const k = element.id.slice("combatStat_".length);
            const text = element.previousElementSibling?.textContent?.trim().replace(/[:：]\s*$/,"");
            const labelKey=element.previousElementSibling?.dataset.i18n?.split(".").pop();
            if (text) names.add([k,i18n.language.startsWith("zh") && traditional[labelKey] || text]);
        }
        names.add(["foodSlots",t("food")+" · "+t("statSlots")]);
        names.add(["drinkSlots",t("drinks")+" · "+t("statSlots")]);
        for (const [key,text] of names) {
            const read = data => key==="attackSpeed" ? data.totalAttackSpeed : data[key] ?? data.combatStats[key];
            const first = read(a), second = read(b);
            if (first===second) continue;
            if (typeof first==="string" || typeof second==="string") {
                row(section.body,text,first?translate(first):"—",second?translate(second):"—","");
                continue;
            }
            if (!Number.isFinite(first) || !Number.isFinite(second)) continue;
            const seconds = key==="attackInterval";
            const percent = !seconds && !(key in a) && !["abilityHaste","tenacity","talismanSlots","foodSlots","drinkSlots"].includes(key);
            const unit = seconds?" s":percent?"%":"";
            const factor = seconds?1e-9:percent?100:1;
            const show = n=>fmt(n*factor,4)+unit;
            const d = (second-first)*factor;
            if (Math.abs(d)<1e-7) continue;
            row(section.body,text,show(first),show(second),signed(d,4)+(percent?" "+t("points"):unit));
        }
        return section.body.children.length ? section.grid : sub(t("noChange"));
    }
    function exportReport() {
        const cols = metrics();
        const records = [[t("member"),t("settings"),t("hours"),t("rounds"),t("slot"),t("before"),t("item"),
            t("buy"),t("sell"),t("net"),t("payback")+" (h)",metric(results.goal)+" · "+t("wins"),t("verdict"),t("need"),
            ...cols.flatMap(k=>[t("base")+" "+metric(k),t("after")+" "+metric(k),t("delta")+" "+metric(k),t("gain")+" % "+metric(k)])]];
        for (const r of ranked().filter(r=>matches(r.candidate,results.search))) {
            const c = r.candidate;
            records.push([name(report.id),context,report.hours,report.rounds,slotLabel(c),pieces(c,"before",true),pieces(c,"after",true),
                r.quote.cost,r.quote.resale,r.quote.net,payback(report.base,r),r.wins,c.unmet?t("unmet"):t(r.verdict),requirement(c).textContent,
                ...cols.flatMap(k=>{
                    const a = report.base.stats[k],b = r.stats[k],change = diff(a,b);
                    return [a,b,change?.delta,percentage(k)?null:change?.percent];
                })]);
        }
        const link = node("a");
        link.href = URL.createObjectURL(new Blob([toCSV(records)],{type:"text/csv;charset=utf-8"}));
        link.download = "gear-comparison.csv";
        link.click();
        setTimeout(()=>URL.revokeObjectURL(link.href),3000);
    }
}
