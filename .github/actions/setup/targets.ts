import { stdin } from 'bun';

interface Task {
  target: string;
  options: { runInCI: boolean | 'always' | 'only' | 'skip' };
}

// Give slow suites their own runners. The two Next builds also need separate
// checkouts because they write different contents to public/llms*.txt.
const dedicated = new Map([
  ['docs:build', 'docs-diffs'],
  ['docs:build-trees-site', 'docs-trees'],
  ['highlights:test', 'highlights'],
  ['diffs:test', 'diffs'],
  ['diffs:test-e2e', 'diffs-e2e'],
  ['trees:test-e2e', 'trees-e2e'],
]);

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
    const name = dedicated.get(target) ?? 'checks';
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
  if (name !== 'checks' && ![...dedicated.values()].includes(name)) {
    throw new Error(`Unknown CI job: ${lane}`);
  }
  console.log(groups.get(name)?.join(' ') ?? '');
}
