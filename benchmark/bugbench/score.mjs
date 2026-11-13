// Score a BreakMyApp run against the planted-bug manifest. No LLM judge: a finding matches a bug
// when its route is one of the bug's routes and every evidence pattern of the bug matches what the
// finding claims and what proved it (title, actual result, evidence, signature, saved assertion).
// The steps are left out: the values they type are not evidence of anything.
//
// A finding that matches no bug can still be a symptom of one: the agent saw the planted bug, but
// described what it did to another page or field. A person who reviews it in review.json can label
// it "real" and add "symptomOf": "<bug id>". Such a finding credits that bug on the all-bugs build,
// the same as a match. Only that label does it; no text is matched, so a symptom never counts unless
// a person tied it to the bug.

/** The routes a bug can be reported on. "*" means any route. */
function bugRoutes(bug) {
  return bug.match?.routes ?? [bug.route];
}

export function routeMatches(bug, finding) {
  const routes = bugRoutes(bug);
  if (routes.includes("*")) return true;
  return routes.includes(finding.route);
}

/** What proved a finding: the verifier's summary, the console and network lines, the saved assertion. */
export function proofText(finding) {
  const evidence = finding.evidence ?? {};
  return [
    evidence.summary,
    ...(evidence.console ?? []).map((event) => event.text),
    ...(evidence.network ?? []).map((event) => `${event.method} ${new URL(event.url, "http://x").pathname} ${event.status ?? event.failure ?? ""}`),
    // Phase 1 adds the assertion the verifier ran. Use it when the finding has one. Phase 4 combines checks under "all".
    ...checksOf(finding.assertion).map((check) => `${check.kind} ${check.value ?? ""} ${check.element?.text ?? check.element?.label ?? check.element?.name ?? ""}`.trim()),
  ]
    .filter(Boolean)
    .join("\n");
}

/** What a finding claims and what proved it, as one string. */
export function findingText(finding) {
  return [finding.title, finding.actual, finding.signature, proofText(finding)].filter(Boolean).join("\n");
}

/** IDs of the bugs whose route and evidence patterns match a finding. */
export function matchFinding(manifest, finding) {
  const text = findingText(finding);
  return manifest.bugs
    .filter((bug) => routeMatches(bug, finding) && bug.match.evidence.every((pattern) => new RegExp(pattern, "i").test(text)))
    .map((bug) => bug.id);
}

// The verifier proves an agent finding in one of two ways: checks the agent stated about the page
// (text, the address the steps end on, an element's state, a count, a field's value), or a failure
// that the detectors saw during the replay. A stated console error or request is a failure too.
const PROVED_ON_PAGE = /^(The page shows |The steps end on )/;
const ON_PAGE_KINDS = new Set(["visible_text", "url_contains", "element_state", "element_count", "field_value"]);

/** The single checks of a saved assertion, as src/findings/assertion.ts reads them. */
function checksOf(assertion) {
  if (!assertion) return [];
  return assertion.kind === "all" ? (assertion.all ?? []).flatMap(checksOf) : [assertion];
}

/**
 * True when what proved a finding is about the bug its claim matches. A crawler finding's title is
 * generated from its proof, so it always is. An agent finding proved by a detector failure must
 * show that failure in the bug's own terms: a 400 from an unrelated form in the replay proves
 * nothing about a rename that does not persist.
 */
export function proofSupports(bug, finding) {
  if (!finding.signature?.startsWith("agent:")) return true;
  const assertion = finding.assertion;
  if (assertion) {
    if (checksOf(assertion).some((check) => ON_PAGE_KINDS.has(check.kind))) return true;
  } else if (PROVED_ON_PAGE.test(finding.evidence?.summary ?? "")) {
    return true;
  }
  const proof = proofText(finding);
  return bug.match.evidence.some((pattern) => new RegExp(pattern, "i").test(proof));
}

/** A finding's review entry, keyed by its signature. */
function reviewEntry(review, finding) {
  return review[finding.signature];
}

/** A finding's review label, keyed by its signature. Unlabeled findings are "pending". */
export function labelOf(review, finding) {
  return reviewEntry(review, finding)?.label ?? "pending";
}

/** The planted bug a person labeled this finding a symptom of, or null. */
export function symptomOf(review, finding) {
  const entry = reviewEntry(review, finding);
  return entry?.label === "real" && entry.symptomOf ? entry.symptomOf : null;
}

/**
 * Throw when a review label names a bug that is not in the manifest, or calls a finding a symptom of
 * a planted bug without labeling it real. Both are typos that would otherwise change recall quietly.
 */
export function checkReview(manifest, review) {
  const ids = new Set(manifest.bugs.map((bug) => bug.id));
  for (const [signature, entry] of Object.entries(review)) {
    if (entry?.symptomOf === undefined) continue;
    if (!ids.has(entry.symptomOf)) throw new Error(`review.json: "symptomOf": "${entry.symptomOf}" on ${signature} names no bug in bugs.json.`);
    if (entry.label !== "real") throw new Error(`review.json: ${signature} is a symptom of ${entry.symptomOf}, so its label must be "real", not "${entry.label}".`);
  }
}

/**
 * Match every finding of one run. Returns, per bug, the matching findings; the findings that match
 * no bug; the findings whose claim matches a bug but whose proof does not (unproven); and the
 * findings that match more than one bug (ambiguous, a sign that evidence patterns overlap).
 * A bug counts as found only through a confirmed, proven finding, or a confirmed finding that a
 * person labeled a symptom of it (see the top of this file). A symptom stays in the unmatched list,
 * so the review file keeps tracking it, and is also listed in symptoms.
 */
export function scoreRun(manifest, findingsFile, review = {}) {
  const startedAt = Date.parse(findingsFile.summary.startedAt);
  const byId = Object.fromEntries(manifest.bugs.map((bug) => [bug.id, bug]));
  const bugs = Object.fromEntries(manifest.bugs.map((bug) => [bug.id, { confirmed: [], suspected: [], firstConfirmedMs: null }]));
  const unmatched = [];
  const unproven = [];
  const ambiguous = [];
  const symptoms = [];
  const credited = new Set();
  const credit = (finding, ids) => {
    credited.add(finding.id);
    for (const id of ids) {
      const entry = bugs[id];
      if (finding.status === "confirmed") {
        entry.confirmed.push(finding.id);
        const at = Date.parse(finding.timestamp) - startedAt;
        if (entry.firstConfirmedMs === null || at < entry.firstConfirmedMs) entry.firstConfirmedMs = at;
      } else {
        entry.suspected.push(finding.id);
      }
    }
  };
  for (const finding of findingsFile.findings) {
    const claimed = matchFinding(manifest, finding);
    if (claimed.length === 0) {
      unmatched.push(finding);
      const bugId = symptomOf(review, finding);
      if (bugId && bugs[bugId]) {
        symptoms.push({ finding, id: bugId });
        credit(finding, [bugId]);
      }
      continue;
    }
    const ids = claimed.filter((id) => proofSupports(byId[id], finding));
    if (ids.length === 0) {
      unproven.push({ finding, claimed });
      continue;
    }
    if (ids.length > 1) ambiguous.push({ finding, ids });
    credit(finding, ids);
  }
  return { bugs, unmatched, unproven, ambiguous, symptoms, credited };
}

function tally(manifest, foundIds, key) {
  const result = {};
  for (const bug of manifest.bugs) {
    const bucket = (result[bug[key]] ??= { found: 0, total: 0 });
    bucket.total += 1;
    if (foundIds.has(bug.id)) bucket.found += 1;
  }
  return result;
}

/**
 * The benchmark numbers for one pass, from its run on the all-bugs build and its run on the clean
 * build: recall (overall, by category, by interaction), precision, false positives on the clean
 * build, dollars per confirmed finding, and minutes to the first confirmed finding.
 *
 * Precision covers the confirmed findings of both builds. A finding is a true positive when it is
 * a proven match of a planted bug on the all-bugs build, or a person labeled it a real bug. Every
 * other confirmed finding is a false positive, including unproven matches and findings still
 * waiting for review, so precision is a lower bound until review is done. A finding labeled a
 * symptom of a planted bug is real only on the all-bugs build: on the clean build that bug is off.
 */
export function passMetrics(manifest, allRun, cleanRun, review) {
  checkReview(manifest, review);
  const all = scoreRun(manifest, allRun, review);
  const found = new Set(Object.entries(all.bugs).filter(([, entry]) => entry.confirmed.length > 0).map(([id]) => id));
  const suspectedOnly = Object.entries(all.bugs)
    .filter(([id, entry]) => !found.has(id) && entry.suspected.length > 0)
    .map(([id]) => id);
  const firstMs = Math.min(...Object.values(all.bugs).map((entry) => entry.firstConfirmedMs ?? Number.POSITIVE_INFINITY));
  const confirmed = (findings) => findings.filter((finding) => finding.status === "confirmed");
  const real = (finding) => labelOf(review, finding) === "real";
  const realOnClean = (finding) => real(finding) && !symptomOf(review, finding);
  const truePositives = [
    ...confirmed(allRun.findings).filter((finding) => all.credited.has(finding.id) || real(finding)),
    ...confirmed(cleanRun.findings).filter(realOnClean),
  ];
  const confirmedCount = confirmed(allRun.findings).length + confirmed(cleanRun.findings).length;
  // Every finding on the clean build is a false positive unless a person labeled it a real bug.
  // A planted-bug match on the clean build is a false positive too: the bug is off there.
  // So is a finding labeled a symptom of a planted bug.
  const falsePositivesClean = confirmed(cleanRun.findings).filter((finding) => !realOnClean(finding));
  // A person labels the unmatched findings of the all-bugs build and every finding of the clean build.
  const toReview = { all: all.unmatched, clean: cleanRun.findings };
  const pending = [...toReview.all, ...toReview.clean].filter((finding) => labelOf(review, finding) === "pending");
  const costAll = allRun.summary.agentCostUsd ?? 0;
  return {
    recall: {
      found: found.size,
      total: manifest.bugs.length,
      rate: round(found.size / manifest.bugs.length, 3),
      byCategory: tally(manifest, found, "category"),
      byInteraction: tally(manifest, found, "interaction"),
    },
    precision: confirmedCount > 0 ? round(truePositives.length / confirmedCount, 3) : null,
    confirmedFindings: confirmedCount,
    falsePositives: confirmedCount - truePositives.length,
    falsePositivesClean: falsePositivesClean.length,
    dollarsPerConfirmed: found.size > 0 ? round(costAll / found.size, 4) : null,
    minutesToFirstConfirmed: Number.isFinite(firstMs) ? round(firstMs / 60_000, 2) : null,
    found: [...found].sort(),
    suspectedOnly: suspectedOnly.sort(),
    suspectedClean: cleanRun.findings.length - confirmed(cleanRun.findings).length,
    unmatchedAll: all.unmatched.length,
    symptomsAll: all.symptoms.length,
    unprovenAll: all.unproven.length,
    ambiguousAll: all.ambiguous.length,
    pendingReview: pending.length,
    costUsd: { all: round(costAll, 4), clean: round(cleanRun.summary.agentCostUsd ?? 0, 4) },
    minutes: { all: round(allRun.summary.durationMs / 60_000, 2), clean: round(cleanRun.summary.durationMs / 60_000, 2) },
    // Detail for the printout and the review file; not saved in the history.
    detail: { toReview, unproven: all.unproven, ambiguous: all.ambiguous, symptoms: all.symptoms },
  };
}

/** Allowed rise in dollars per confirmed finding before the gate fails, from the roadmap. */
export const COST_RISE_LIMIT = 0.2;

/**
 * The commit whose runs form the baseline for an entry, chosen from the commits of the candidate runs.
 * Returns { commit } for the runs to compare with, plus { landed, pr } when those runs stand for the
 * squash commit of a merged pull request, or null when there is no baseline.
 *
 * With isAncestor(ancestor, descendant), which answers true, false, or null when git does not know
 * a commit, the baseline is the nearest ancestor of the entry's commit: an ancestor that no other
 * candidate ancestor descends from. Branches are merged in any order, so a later line in the
 * history can be an older commit, or a commit on another branch; neither is a baseline. When two
 * nearest ancestors remain (two branches merged before the entry's commit), the later one in the
 * file wins. When no candidate is an ancestor, there is no baseline.
 *
 * main squash-merges pull requests, so a run on a branch commit is never an ancestor of later work.
 * With landedAs(run), which answers { commit, pr } for the squash commit of the merged pull request
 * that holds the run's commit, or null, such a run stands for its squash commit: when that commit is
 * an ancestor, the run is a baseline for the entry. When several commits stand for one squash
 * commit (the squash commit itself, or several commits of one branch), the squash commit's own runs
 * win, and otherwise the commit with the later line in the file.
 *
 * Without isAncestor, or when git knows none of the commits (a shallow clone, or the entry's own
 * commit is unknown), the baseline is the last other commit in the file.
 */
export function baselineCommit(candidates, entry, isAncestor, landedAs) {
  const fileOrder = { commit: candidates.at(-1).commit };
  if (!isAncestor) return fileOrder;
  const lastLine = (commit) => candidates.findLastIndex((item) => item.commit === commit);
  const commits = [...new Set(candidates.map((item) => item.commit))];
  const known = commits.map((commit) => {
    const ancestor = isAncestor(commit, entry.commit);
    if (ancestor === true || !landedAs) return { commit, at: commit, ancestor };
    const landed = landedAs(candidates[lastLine(commit)]);
    if (!landed) return { commit, at: commit, ancestor };
    // Runs that squash-merged as the entry's own commit measured its code: like runs at the same commit, not a baseline.
    return { commit, at: landed.commit, pr: landed.pr, ancestor: landed.commit === entry.commit ? false : isAncestor(landed.commit, entry.commit) };
  });
  if (known.every((item) => item.ancestor === null)) return fileOrder;
  const ancestors = known.filter((item) => item.ancestor === true);
  const nearest = ancestors.filter((item) => !ancestors.some((other) => other.at !== item.at && isAncestor(item.at, other.at) === true));
  if (nearest.length === 0) return null;
  // One commit per squash commit: the squash commit itself, else the branch commit with the later line.
  const byLanding = new Map();
  for (const item of nearest) {
    const held = byLanding.get(item.at);
    if (!held || (held.commit !== held.at && (item.commit === item.at || lastLine(item.commit) > lastLine(held.commit)))) byLanding.set(item.at, item);
  }
  const best = [...byLanding.values()].reduce((top, item) => (lastLine(item.commit) > lastLine(top.commit) ? item : top));
  return best.commit === best.at ? { commit: best.commit } : { commit: best.commit, landed: best.at, ...(best.pr ? { pr: best.pr } : {}) };
}

/**
 * The gate for later phases. The runs of the same pass at the nearest earlier commit (see
 * baselineCommit), with the same manifest and a clean working tree, form the baseline window. The
 * runs at the new entry's commit, the new entry included, are judged by their median, so one
 * unlucky AI run does not fail the gate and three runs per commit give a stable verdict.
 * Fails when the median recall or the median precision is below the lowest baseline value, when
 * the median false positives on the clean build are above the highest baseline count, or when the
 * median dollars per confirmed finding are more than COST_RISE_LIMIT above the highest baseline value.
 */
export function gate(history, entry, options = {}) {
  const baseline = baselineRuns(history, entry, options);
  if (baseline === null) return { baseline: null, problems: [] };
  const { window, ...found } = baseline;
  const { commit } = found;
  const current = [...history.filter((item) => comparable(entry, item) && item.commit === entry.commit && item !== entry), entry];
  const runs = current.length === 1 ? "" : ` (median of ${current.length} runs)`;
  const problems = [];
  const recall = median(current.map((item) => item.recall.found));
  const minFound = Math.min(...window.map((item) => item.recall.found));
  if (recall < minFound) problems.push(`recall fell to ${recall}/${entry.recall.total}${runs}; the lowest at ${commit} was ${minFound}`);
  const precisions = window.map((item) => item.precision).filter((value) => value !== null && value !== undefined);
  const currentPrecisions = current.map((item) => item.precision).filter((value) => value !== null && value !== undefined);
  if (precisions.length > 0 && currentPrecisions.length > 0) {
    const precision = median(currentPrecisions);
    const minPrecision = Math.min(...precisions);
    if (precision < minPrecision) problems.push(`precision fell to ${precision}${runs}; the lowest at ${commit} was ${minPrecision}`);
  }
  const falsePositives = median(current.map((item) => item.falsePositivesClean));
  const maxFalse = Math.max(...window.map((item) => item.falsePositivesClean));
  if (falsePositives > maxFalse) problems.push(`false positives on the clean build rose to ${falsePositives}${runs}; the highest at ${commit} was ${maxFalse}`);
  const costs = window.map((item) => item.dollarsPerConfirmed).filter((value) => value !== null && value > 0);
  const currentCosts = current.map((item) => item.dollarsPerConfirmed).filter((value) => value !== null);
  if (costs.length > 0 && currentCosts.length > 0) {
    const cost = median(currentCosts);
    const maxCost = Math.max(...costs);
    if (cost > maxCost * (1 + COST_RISE_LIMIT)) {
      problems.push(`dollars per confirmed finding rose to $${cost}${runs}; the highest at ${commit} was $${maxCost}, and the limit is ${COST_RISE_LIMIT * 100}% more`);
    }
  }
  return { baseline: { ...found, runs: window.length }, current: current.length, problems };
}

const comparable = (entry, item) => item.pass === entry.pass && item.manifest === entry.manifest && item.commit && !item.dirty;

/**
 * The baseline window for an entry: { commit, landed?, pr?, window } with the runs of the same pass,
 * manifest, and a clean tree at the commit baselineCommit picks, or null when there is none.
 */
export function baselineRuns(history, entry, { isAncestor, landedAs } = {}) {
  const candidates = history.filter((item) => comparable(entry, item) && item.commit !== entry.commit);
  if (candidates.length === 0) return null;
  const baseline = baselineCommit(candidates, entry, isAncestor, landedAs);
  if (baseline === null) return null;
  return { ...baseline, window: candidates.filter((item) => item.commit === baseline.commit) };
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/**
 * Add the unmatched findings of a run to the review file. Existing labels stay; a new signature
 * gets the label "pending" until a person sets "real" or "false-positive".
 */
export function updateReview(review, unmatched, { build, pass, date }) {
  for (const finding of unmatched) {
    const entry = (review[finding.signature] ??= {
      label: "pending",
      title: finding.title,
      route: finding.route,
      status: finding.status,
      builds: [],
      passes: [],
      firstSeen: date,
      note: "",
    });
    // A rescore can visit older runs after newer ones, so the dates only widen.
    if (!entry.firstSeen || date < entry.firstSeen) entry.firstSeen = date;
    if (!entry.lastSeen || date > entry.lastSeen) entry.lastSeen = date;
    // A person may edit the file by hand, so the lists can be missing.
    entry.builds ??= [];
    entry.passes ??= [];
    if (!entry.builds.includes(build)) entry.builds.push(build);
    if (!entry.passes.includes(pass)) entry.passes.push(pass);
  }
  return review;
}

function round(value, digits) {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

/**
 * Why an AI pass did not run as asked: one line per build whose agent never ran or stopped on an
 * error, such as refused credentials. Such a build keeps only the crawler's findings, so its numbers
 * would pass for an AI result. A run saved before `agentError` existed carries the error at the end
 * of its agent summary. `runs` is a list of { build, run }, where run is a findings.json.
 */
export function agentFailures(pass, runs) {
  if (pass === "crawler") return [];
  return runs.flatMap(({ build, run }) => {
    const { agent, agentError } = run.summary;
    if (!agent) return [`${pass}: the agent did not run on the ${build} build`];
    const error = agentError ?? agent.match(/ · failed: (.*)$/)?.[1];
    return error ? [`${pass}: the agent stopped on the ${build} build: ${error}`] : [];
  });
}
