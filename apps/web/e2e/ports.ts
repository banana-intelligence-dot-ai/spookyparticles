/** Fixed local addresses for the fresh-user e2e (#109). Everything binds to 127.0.0.1. */
const host = "127.0.0.1";
const appPort = 3100;
const oauthPort = 4580;
const dbProxyPort = 5480;

export const E2E = {
  host,
  appPort,
  oauthPort,
  dbProxyPort,
  appUrl: `http://${host}:${appPort}`,
  oauthUrl: `http://${host}:${oauthPort}`,
  dbProxyUrl: `http://${host}:${dbProxyPort}`,
};
