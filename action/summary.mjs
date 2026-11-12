// Print GitHub Actions outputs from a findings.json file.
import { readFileSync } from "node:fs";

const file = JSON.parse(readFileSync(process.argv[2], "utf8"));
const { summary } = file;
console.log(`score=${summary.score.value ?? ""}`);
console.log(`confirmed=${summary.counts.confirmed}`);
console.log(`pages=${summary.pages}`);
console.log(`interactions=${summary.interactions}`);
console.log(`report=breakmyapp-results/latest/index.html`);
const changes = summary.changes;
console.log(`new=${changes ? changes.new : ""}`);
console.log(`fixed=${changes ? changes.fixed : ""}`);
