export type SetupConnectionStatus = "missing" | "syncing" | "synced" | "errored";

type SetupConnection = {
  provider: string;
  status: string;
  sync: { phase: string; finishedAt: unknown; error?: string | null } | null;
};

type SetupJob = { status: string; watched?: boolean };
type SetupProject = { elsewhere?: unknown };

export type SetupStatus = {
  ready: boolean;
  github: SetupConnectionStatus;
  vercel: SetupConnectionStatus;
  broken: number;
  jobs: { total: number; watched: number; issues: number };
  elsewhere: number;
  next: string;
  links: { connect: string; today: string; jobs: string };
};

/**
 * Hosts Spooky reads through a connection. Any one synced makes setup ready, as does one watched job:
 * check-ins and URL checks work on any host. GitHub is not a host here; it is for the fixer only.
 */
export const SETUP_HOSTS = ["vercel"] as const;

/** The setup.md section for an account with no host: watch a URL or add a check-in. The heading "No host: watch a URL" makes this anchor. */
export const NO_HOST_ANCHOR = "no-host-watch-a-url";

export function connectionSetupStatus(connections: SetupConnection[], provider: "github" | (typeof SETUP_HOSTS)[number]): SetupConnectionStatus {
  const matching = connections.filter((connection) => connection.provider === provider);
  if (matching.some((connection) => connection.status === "active" && connection.sync?.phase === "done" && Boolean(connection.sync.finishedAt))) {
    return "synced";
  }
  if (matching.some((connection) => connection.status === "active" && !connection.sync?.error)) return "syncing";
  if (matching.some((connection) => connection.status === "errored" || Boolean(connection.sync?.error))) return "errored";
  return "missing";
}

export function nextSetupStep(
  github: SetupConnectionStatus,
  vercel: SetupConnectionStatus,
  broken: number,
  connectLink: string,
  watched = 0,
): string {
  if (vercel === "missing" && watched === 0) return `Connect a host at ${connectLink}, or add a check-in with your agent: ${new URL(`/setup.md#${NO_HOST_ANCHOR}`, connectLink).toString()}`;
  // Once setup is ready, a connection still reading or needing attention is optional. Something broken outranks it.
  const ready = watched > 0 || vercel === "synced";
  if (ready && broken > 0) return `${broken} broken now. Read them with: sh ~/.config/spooky/spooky.sh problems`;
  if (github === "syncing" || vercel === "syncing") return "First read is running. This takes a minute or two.";
  if (github === "errored" || vercel === "errored") return `A connection needs attention at ${connectLink}.`;
  if (broken > 0) return `${broken} broken now. Read them with: sh ~/.config/spooky/spooky.sh problems`;
  return "All clear. Turn on agent alerts next: sh ~/.config/spooky/spooky.sh alerts";
}

export function setupStatus(
  input: {
    connections: SetupConnection[];
    incidents: { incidents: unknown[] };
    jobs: SetupJob[];
    projects: { projects: SetupProject[] };
  },
  origin: string,
): SetupStatus {
  const links = {
    connect: new URL("/app", origin).toString(),
    today: new URL("/app", origin).toString(),
    jobs: new URL("/app/jobs", origin).toString(),
  };
  const github = connectionSetupStatus(input.connections, "github");
  const vercel = connectionSetupStatus(input.connections, "vercel");
  const broken = input.incidents.incidents.length;
  const hasWatchedField = input.jobs.some((job) => Object.hasOwn(job, "watched"));
  const watched = hasWatchedField ? input.jobs.filter((job) => job.watched === true).length : input.jobs.length;
  const hostSynced = SETUP_HOSTS.some((host) => connectionSetupStatus(input.connections, host) === "synced");
  return {
    ready: watched > 0 || hostSynced,
    github,
    vercel,
    broken,
    jobs: {
      total: input.jobs.length,
      watched,
      issues: input.jobs.filter((job) => ["late", "down", "never_checked_in"].includes(job.status)).length,
    },
    elsewhere: input.projects.projects.filter((project) => Boolean(project.elsewhere)).length,
    next: nextSetupStep(github, vercel, broken, links.connect, watched),
    links,
  };
}

function connectionWords(status: SetupConnectionStatus, connectLink: string, ready: boolean): string {
  // Once setup is ready, a host that is not connected is a choice, not a wait.
  if (status === "missing") return ready ? "not connected (optional)" : `waiting (connect it at ${connectLink})`;
  if (status === "errored") return `needs attention (open ${connectLink})`;
  return status;
}

export function formatSetupText(status: SetupStatus): string {
  return [
    `GitHub: ${connectionWords(status.github, status.links.connect, status.ready)}`,
    `Vercel: ${connectionWords(status.vercel, status.links.connect, status.ready)}`,
    `Broken now: ${status.broken}`,
    `Scheduled jobs: ${status.jobs.watched} watched, ${status.jobs.issues} needs a look`,
    `Still on another host: ${status.elsewhere}`,
    `Next: ${status.next}`,
    "",
  ].join("\n");
}
