// Replay the real run log in the hero terminal at a readable pace, once.
(function () {
  const terminal = document.getElementById("terminal");
  const source = document.getElementById("run-log");
  if (!terminal || !source) return;
  const lines = source.textContent.replace(/\s+$/, "").split("\n");
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  function render(line) {
    const el = document.createElement("span");
    el.className = "line";
    const stamp = line.match(/^(\s+\d+:\d\d)  (.*)$/);
    const summary =
      !stamp && line.match(/^(Results|Checks|Not run|Not (?:checked|tested|attributed):|Baseline|Score|Report|Findings|Tests|AI|Stopped early:)(\s+)(.*)$/);
    if (stamp) {
      const rest = stamp[2];
      const finding = rest.match(/^x (HIGH|MED |LOW |CRIT)\s+(.*)$/);
      const ts = document.createElement("span");
      ts.className = "ts";
      ts.textContent = stamp[1] + "  ";
      el.appendChild(ts);
      if (finding) {
        const mark = document.createElement("span");
        mark.className = /HIGH|CRIT/.test(finding[1]) ? "high" : /MED/.test(finding[1]) ? "med" : "dim";
        mark.textContent = "✗ " + finding[1] + "  ";
        const title = document.createElement("span");
        title.className = "bold";
        title.textContent = finding[2];
        el.append(mark, title);
      } else if (/^(mobile|done|AI )/.test(rest)) {
        const t = document.createElement("span");
        t.className = "dim";
        t.textContent = rest;
        el.appendChild(t);
      } else {
        const m = rest.match(/^(\S+)(\s*)(.*)$/);
        const path = document.createElement("span");
        path.className = "path";
        path.textContent = m ? m[1] + m[2] : rest;
        const detail = document.createElement("span");
        detail.className = "dim";
        detail.textContent = m ? m[3] : "";
        el.append(path, detail);
      }
    } else if (summary) {
      const k = document.createElement("span");
      k.className = "bold";
      k.textContent = summary[1] + summary[2];
      const v = document.createElement("span");
      v.className = /^Score/.test(line) ? "bold" : /^(Not |Stopped early:)/.test(line) ? "dim" : "path";
      v.textContent = summary[3];
      el.append(k, v);
    } else if (/^No confirmed bugs/.test(line)) {
      el.className += " ok bold";
      el.textContent = line;
    } else if (line.startsWith("BreakMyApp ")) {
      const sep = line.indexOf(" · ");
      if (sep >= 0) {
        const name = document.createElement("span");
        name.className = "bold";
        name.textContent = line.slice(0, sep);
        const byline = document.createElement("span");
        byline.className = "dim";
        byline.textContent = line.slice(sep);
        el.append(name, byline);
      } else {
        el.className += " bold";
        el.textContent = line;
      }
    } else {
      el.className += " dim";
      el.textContent = line;
    }
    return el;
  }

  function stampSeconds(line) {
    let start = 0;
    while (start < line.length && line[start] === " ") start += 1;
    if (start === 0 || start > 2) return null;
    const colon = line.indexOf(":", start);
    if (colon < start + 1 || colon > start + 2) return null;
    if (line.slice(colon + 3, colon + 5) !== "  ") return null;
    const mins = Number(line.slice(start, colon));
    const secs = Number(line.slice(colon + 1, colon + 3));
    if (!Number.isInteger(mins) || !Number.isInteger(secs) || mins < 0 || secs < 0 || secs >= 60) return null;
    return mins * 60 + secs;
  }

  function groupChunks(allLines) {
    const groups = [];
    let index = 0;

    const headerLines = [];
    while (index < allLines.length && stampSeconds(allLines[index]) === null) {
      headerLines.push(allLines[index]);
      index += 1;
    }
    if (headerLines.length > 0) {
      groups.push({ lines: headerLines, kind: "header", stamp: null, isSevere: false });
    }

    let inSummary = false;
    let current = null;
    for (; index < allLines.length; index += 1) {
      const line = allLines[index];
      const sec = inSummary ? null : stampSeconds(line);
      if (sec !== null) {
        const rest = line.slice(line.indexOf(":", 2) + 5);
        const isFinding = rest.startsWith("x ");
        const severity = isFinding ? rest.slice(2, 6).trim() : "";
        const isDone = rest === "done";
        current = {
          lines: [line],
          kind: isDone ? "done" : isFinding ? "finding" : "route",
          stamp: sec,
          isSevere: severity === "CRIT" || severity === "HIGH",
        };
        groups.push(current);
        if (isDone) {
          inSummary = true;
          current = null;
        }
      } else if (!inSummary && current) {
        current.lines.push(line);
      } else {
        if (!current || line === "" || line.startsWith("Checks")) {
          current = { lines: [line], kind: "summary", stamp: null, isSevere: false };
          groups.push(current);
        } else {
          current.lines.push(line);
        }
      }
    }
    return groups;
  }

  function dwellAfter(prevChunk, nextChunk) {
    if (prevChunk.kind === "header") return 800;
    if (prevChunk.kind === "done") return 950;
    if (prevChunk.kind === "summary") return 2000;
    const dt =
      prevChunk.stamp !== null && nextChunk.stamp !== null
        ? Math.max(0, nextChunk.stamp - prevChunk.stamp)
        : 0;
    if (prevChunk.kind === "finding") {
      return (prevChunk.isSevere ? 2600 : 2200) + Math.min(400, dt * 60);
    }
    return 950 + Math.min(450, dt * 80);
  }

  const chunks = groupChunks(lines);
  const hint = terminal.querySelector(".hint");
  let autoFollow = true;
  let ignoreScrollUntil = 0;

  function appendChunk(chunk, smoothScroll) {
    const frag = document.createDocumentFragment();
    for (let i = 0; i < chunk.lines.length; i += 1) {
      frag.appendChild(render(chunk.lines[i]));
    }
    terminal.appendChild(frag);
    if (smoothScroll && autoFollow && terminal.scrollHeight > terminal.clientHeight) {
      ignoreScrollUntil = performance.now() + 550;
      terminal.scrollTo({ top: terminal.scrollHeight, behavior: "smooth" });
    }
  }

  if (reduced) {
    for (let i = 0; i < chunks.length; i += 1) appendChunk(chunks[i], false);
    terminal.scrollTop = terminal.scrollHeight;
    if (hint) hint.textContent = "real run · fixtures/broken";
    return;
  }

  if (chunks.length === 0) return;
  appendChunk(chunks[0], false);

  let nextIndex = 1;
  let timerId = null;
  let nextAt = 0;
  let remainingMs = 0;
  let hovered = false;

  function isAtBottom() {
    return terminal.scrollHeight - terminal.scrollTop - terminal.clientHeight <= 24;
  }

  terminal.addEventListener(
    "wheel",
    (e) => {
      if (e.deltaY < 0) {
        const wasAnimating = performance.now() < ignoreScrollUntil;
        autoFollow = false;
        ignoreScrollUntil = 0;
        if (wasAnimating) terminal.scrollTop = terminal.scrollTop;
      }
    },
    { passive: true },
  );

  terminal.addEventListener(
    "pointerdown",
    () => {
      ignoreScrollUntil = 0;
    },
    { passive: true },
  );

  terminal.addEventListener(
    "touchmove",
    () => {
      if (!isAtBottom()) {
        autoFollow = false;
        ignoreScrollUntil = 0;
      }
    },
    { passive: true },
  );

  terminal.addEventListener(
    "scroll",
    () => {
      if (isAtBottom()) {
        autoFollow = true;
      } else if (performance.now() > ignoreScrollUntil) {
        autoFollow = false;
      }
    },
    { passive: true },
  );

  function schedule(delayMs) {
    nextAt = performance.now() + delayMs;
    timerId = setTimeout(step, delayMs);
  }

  function step() {
    timerId = null;
    if (hovered || nextIndex >= chunks.length) return;
    const chunk = chunks[nextIndex];
    appendChunk(chunk, true);
    nextIndex += 1;
    if (nextIndex >= chunks.length) {
      if (hint) hint.textContent = "real run · fixtures/broken";
      return;
    }
    schedule(dwellAfter(chunk, chunks[nextIndex]));
  }

  terminal.addEventListener("pointerenter", (e) => {
    if (e.pointerType !== "mouse" || nextIndex >= chunks.length) return;
    hovered = true;
    if (timerId !== null) {
      clearTimeout(timerId);
      timerId = null;
    }
    remainingMs = Math.max(250, nextAt - performance.now());
    if (hint) hint.textContent = "paused";
  });

  terminal.addEventListener("pointerleave", (e) => {
    if (e.pointerType !== "mouse" || !hovered) return;
    hovered = false;
    if (nextIndex < chunks.length) {
      if (hint) hint.textContent = "replaying a real run";
      schedule(remainingMs);
    }
  });

  if (chunks.length > 1) {
    schedule(dwellAfter(chunks[0], chunks[1]));
  } else if (hint) {
    hint.textContent = "real run · fixtures/broken";
  }
})();

document.querySelectorAll("[data-copy]").forEach((button) => {
  button.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(button.getAttribute("data-copy"));
      const label = button.textContent;
      button.textContent = "Copied";
      setTimeout(() => (button.textContent = label), 1500);
    } catch {
      button.textContent = "Select and copy";
    }
  });
});
