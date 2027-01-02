// Spot the bug. The page already shows the first answer, so without this script the section still
// reads as a finding. The script hides the answers and lets the visitor look for them.
(function () {
  const spot = document.getElementById("spot");
  if (!spot) return;
  const pick = spot.querySelector(".pick");
  const picks = [...pick.querySelectorAll("button")];
  const apps = [...spot.querySelectorAll(".app")];
  const text = spot.querySelector(".answer p");
  const report = spot.querySelector(".answer a");
  const next = spot.querySelector(".answer button");
  let current = 0;

  function show(prompt) {
    const app = apps[current];
    const found = app.classList.contains("found");
    apps.forEach((other, i) => (other.hidden = i !== current));
    picks.forEach((button, i) => button.setAttribute("aria-pressed", String(i === current)));
    text.textContent = found ? app.dataset.say : prompt;
    report.hidden = !found;
    report.href = app.dataset.report;
    next.textContent = found ? "Next screen" : "Show me";
  }

  function open(index) {
    current = index;
    show("Click where you think it is.");
  }

  function reveal() {
    apps[current].querySelectorAll(".miss").forEach((miss) => miss.remove());
    apps[current].classList.add("found");
    show();
  }

  function guess(event) {
    const app = apps[current];
    if (app.classList.contains("found")) return;
    const { clientX: x, clientY: y } = event;
    const hit = [...app.querySelectorAll(".mark")].some((mark) => {
      const box = mark.getBoundingClientRect();
      return x >= box.left && x <= box.right && y >= box.top && y <= box.bottom;
    });
    if (hit) return reveal();
    const view = app.querySelector(".view");
    const box = view.getBoundingClientRect();
    const miss = document.createElement("span");
    miss.className = "miss";
    miss.style.left = `${x - box.left}px`;
    miss.style.top = `${y - box.top}px`;
    view.append(miss);
    show("That’s not it. Try again.");
  }

  apps.forEach((app) => {
    app.classList.remove("found");
    app.querySelector(".view").addEventListener("click", guess);
  });
  picks.forEach((button, i) => button.addEventListener("click", () => open(i)));
  next.addEventListener("click", () => {
    if (apps[current].classList.contains("found")) open((current + 1) % apps.length);
    else reveal();
  });
  pick.hidden = false;
  next.hidden = false;
  open(0);
})();
