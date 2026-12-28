import { stdin } from 'bun';

interface Task {
  target: string;
  options: { runInCI: boolean | 'always' | 'only' | 'skip' };
}

interface Job {
  name: string;
  targets: string[];
  shard?: string;
}

// Each checkout has its own CPU budget and build outputs. In particular, the
// two Next builds generate different contents for the same public/llms*.txt.
function jobFor(target: string): string {
  switch (target) {
    case 'docs:build':
      return 'docs-diffs';
    case 'docs:build-trees-site':
      return 'docs-trees';
    case 'highlights:test':
      return 'highlights';
    case 'diffs:test':
      return 'diffs';
    case 'words:test':
    case 'words:test-node':
    case 'words:test-react':
      return 'words';
    case 'diffs:test-e2e':
    case 'trees:test-e2e':
      return 'browsers';
    default:
      return 'checks';
  }
}

// Only named root checks opt in to 'always'. Other tasks using that setting
// include local formatters, benchmarks and dev servers with no CI entry point.
const { tasks }: { tasks: Record<string, Record<string, Task>> } =
  await stdin.json();
const groups = new Map<string, string[]>([
  ['checks', ['root:lint', 'root:lint-css']],
]);
for (const project of Object.values(tasks)) {
  for (const { target, options } of Object.values(project)) {
    if (options.runInCI !== true && options.runInCI !== 'only') continue;
    const name = jobFor(target);
    const targets = groups.get(name) ?? [];
    targets.push(target);
    groups.set(name, targets);
  }
}

const include: Job[] = [];
for (const [name, targets] of groups) {
  if (name === 'browsers') {
    // Both suites use four workers. Trees can start while Diffs builds.
    const count = 3;
    for (let i = 1; i <= count; i++) {
      include.push({ name: `browsers-${i}`, targets, shard: `${i}/${count}` });
    }
  } else {
    include.push({ name, targets });
  }
}
console.log(JSON.stringify({ include }));
