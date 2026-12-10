/** Each answer is copied word for word from content/ai-agent-skipped-tests.md (a test checks it). */
export const FAQ: [string, string][] = [
  [
    "How can an agent's PR weaken its own tests?",
    "The agent writes the code and the checks together.",
  ],
  [
    "How do I add the test guard?",
    "Pin the full commit sha, not a branch. Use pull_request, never pull_request_target.",
  ],
  [
    "What can the test guard not do?",
    "A PR can change or turn off the workflow that runs the guard.",
  ],
];
