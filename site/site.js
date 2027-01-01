// Replay the real run log in the hero terminal, paced by its timestamps, once.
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

  const stamped = lines.map((line) => {
    const m = line.match(/^\s+(\d+):(\d\d)  /);
    return m ? Number(m[1]) * 60 + Number(m[2]) : null;
  });
  const last = stamped.filter((v) => v !== null).pop() || 1;
  const speed = 8;
  let played = 0;
  const hint = terminal.querySelector(".hint");

  function show(index) {
    terminal.appendChild(render(lines[index]));
    terminal.scrollTop = terminal.scrollHeight;
  }

  if (reduced) {
    lines.forEach((_, i) => show(i));
    if (hint) hint.textContent = "real run · fixtures/broken";
    return;
  }

  let base = null;
  lines.forEach((line, i) => {
    let at;
    if (stamped[i] !== null) {
      base = stamped[i];
      at = (base / speed) * 1000;
    } else if (base === null) {
      at = i * 120;
    } else {
      at = (base / speed) * 1000 + (i > 0 && stamped[i - 1] === null ? 60 : 30);
      if (stamped.slice(0, i).every((v) => v === null)) at = i * 120;
      if (i > 0 && stamped[i - 1] !== null) at = (stamped[i - 1] / speed) * 1000 + 40;
    }
    if (base !== null && stamped[i] === null && i > lines.findIndex((l) => /done$/.test(l))) at = (last / speed) * 1000 + 300 + (i - lines.findIndex((l) => /done$/.test(l))) * 90;
    setTimeout(() => {
      show(i);
      played += 1;
      if (hint && played === lines.length) hint.textContent = "real run · fixtures/broken";
    }, at);
  });

  const start = terminal.getBoundingClientRect().top;
  void start;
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
