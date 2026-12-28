import { stdin } from 'bun';

interface Task {
  target: string;
  options: { runInCI: boolean | 'always' | 'only' | 'skip' };
}

// The two Next builds write different contents to the same public/llms*.txt
// files, so they need separate checkouts to run at the same time.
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
    case 'diffs:test-e2e':
      return 'diffs-e2e';
    case 'trees:test-e2e':
      return 'trees-e2e';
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

// The numbered Diffs jobs split one suite with Playwright's --shard flag.
// Without an argument, show the full plan locally.
const lane = process.argv[2];
if (lane == null) {
  console.log(JSON.stringify(Object.fromEntries(groups), null, 2));
} else {
  const name = lane.replace(/-\d+$/, '');
  console.log(groups.get(name)?.join(' ') ?? '');
}
