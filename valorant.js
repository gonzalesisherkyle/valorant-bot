const axios = require("axios");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const readline = require("readline/promises");
const { exec } = require("child_process");

const AUTHORIZE_URL = "https://auth.riotgames.com/authorize";
const ENTITLEMENTS_URL = "https://entitlements.auth.riotgames.com/api/token/v1";
const PLAYER_AFFINITY_URL =
  "https://riot-geo.pas.si.riotgames.com/pas/v1/product/valorant";
const USERINFO_URL = "https://auth.riotgames.com/userinfo";
const VERSION_URL = "https://valorant-api.com/v1/version";
const SKIN_LEVEL_URL = "https://valorant-api.com/v1/weapons/skinlevels";
const RIOT_REDIRECT_URI = "https://playvalorant.com/opt_in";
const VP_CURRENCY_ID = "85ad13f7-3d1b-5128-9eb2-7cd8ee0b5741";

const RIOT_REGION = (process.env.RIOT_REGION || "ap").toLowerCase();
const SESSION_FILE = path.resolve(
  process.cwd(),
  process.env.RIOT_SESSION_FILE || ".riot-session.json",
);

const PLATFORM_DATA = Buffer.from(
  JSON.stringify({
    platformType: "PC",
    platformOS: "Windows",
    platformOSVersion: "10.0.19045.1.256.64bit",
    platformChipset: "Unknown",
  }),
).toString("base64");

let activeLoginPromise = null;

function createAuthorizeUrl(state) {
  const params = new URLSearchParams({
    client_id: "play-valorant-web-prod",
    redirect_uri: RIOT_REDIRECT_URI,
    response_type: "token id_token",
    scope: "account openid",
    nonce: crypto.randomUUID(),
    state,
  });

  return `${AUTHORIZE_URL}?${params.toString()}`;
}

function openBrowser(url) {
  return new Promise((resolve, reject) => {
    let command;

    if (process.platform === "win32") {
      command = `start "" "${url}"`;
    } else if (process.platform === "darwin") {
      command = `open "${url}"`;
    } else {
      command = `xdg-open "${url}"`;
    }

    exec(command, (error) => {
      if (error) {
        reject(
          new Error(
            `Unable to open your browser automatically. Open this URL manually: ${url}`,
          ),
        );
        return;
      }

      resolve();
    });
  });
}

function readSessionFile() {
  if (!fs.existsSync(SESSION_FILE)) {
    return null;
  }

  try {
    return JSON.parse(fs.readFileSync(SESSION_FILE, "utf8"));
  } catch (error) {
    throw new Error(`Failed to parse session file ${SESSION_FILE}: ${error.message}`);
  }
}

function writeSessionFile(session) {
  fs.writeFileSync(SESSION_FILE, JSON.stringify(session, null, 2), "utf8");
}

function getStoredSession() {
  const session = readSessionFile();

  if (!session?.accessToken || !session?.expiresAt) {
    return null;
  }

  return session;
}

function isSessionValid(session) {
  return Boolean(
    session?.accessToken &&
      session?.expiresAt &&
      Date.now() < new Date(session.expiresAt).getTime(),
  );
}

function getSessionExpiryDate(expiresInSeconds) {
  return new Date(Date.now() + (Number(expiresInSeconds) - 60) * 1000);
}

function getHashFromRedirectInput(input) {
  const trimmed = input.trim();

  if (!trimmed) {
    throw new Error("No redirect URL was entered.");
  }

  try {
    const url = new URL(trimmed);

    if (url.hash) {
      return url.hash.slice(1);
    }

    if (url.search) {
      return url.search.slice(1);
    }
  } catch (_) {
    // The user may paste only the fragment, which is fine.
  }

  if (trimmed.includes("#")) {
    return trimmed.slice(trimmed.indexOf("#") + 1);
  }

  if (trimmed.startsWith("?") || trimmed.startsWith("#")) {
    return trimmed.slice(1);
  }

  return trimmed;
}

function parseRedirectInput(input) {
  const params = new URLSearchParams(getHashFromRedirectInput(input));

  return {
    accessToken: params.get("access_token"),
    idToken: params.get("id_token"),
    expiresIn: params.get("expires_in"),
    state: params.get("state"),
  };
}

async function promptForRedirectUrl(authorizeUrl) {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });

  try {
    console.log("");
    console.log("[auth] Riot login opened in your browser.");
    console.log("[auth] If it did not open, use this URL:");
    console.log(authorizeUrl);
    console.log("");
    console.log(
      "[auth] After login, copy the full playvalorant.com/opt_in URL from the address bar.",
    );
    console.log("[auth] It must contain #access_token=...");
    console.log("");

    return await rl.question("[auth] Paste the final redirected URL here: ");
  } finally {
    rl.close();
  }
}

async function getEntitlementsToken(accessToken) {
  try {
    const response = await axios.post(
      ENTITLEMENTS_URL,
      {},
      {
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
        },
      },
    );

    if (!response.data?.entitlements_token) {
      throw new Error("Entitlements response did not include a token.");
    }

    return response.data.entitlements_token;
  } catch (error) {
    throw new Error(`Failed to get entitlements token: ${error.message}`);
  }
}

async function getUserInfo(accessToken) {
  try {
    const response = await axios.post(
      USERINFO_URL,
      {},
      {
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
        },
      },
    );

    if (!response.data?.sub) {
      throw new Error("Riot user info response did not include a PUUID.");
    }

    return response.data;
  } catch (error) {
    throw new Error(`Failed to get Riot user info: ${error.message}`);
  }
}

async function getPlayerAffinity(accessToken, idToken) {
  if (!idToken) {
    return null;
  }

  try {
    const response = await axios.put(
      PLAYER_AFFINITY_URL,
      { id_token: idToken },
      {
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
        },
      },
    );

    return response.data?.affinities?.live || null;
  } catch (error) {
    console.warn(
      `[valorant] Failed to fetch player affinity; using RIOT_REGION=${RIOT_REGION}: ${error.message}`,
    );
    return null;
  }
}

async function createAuthenticatedSession(accessToken, idToken, expiresIn) {
  const [entitlementsToken, userInfo, affinityRegion] = await Promise.all([
    getEntitlementsToken(accessToken),
    getUserInfo(accessToken),
    getPlayerAffinity(accessToken, idToken),
  ]);

  const session = {
    accessToken,
    idToken,
    entitlementsToken,
    puuid: userInfo.sub,
    accountLabel:
      userInfo?.acct?.game_name && userInfo?.acct?.tag_line
        ? `${userInfo.acct.game_name}#${userInfo.acct.tag_line}`
        : "Riot Account",
    username:
      userInfo?.acct?.game_name ||
      userInfo?.preferred_username ||
      "Riot Account",
    region: affinityRegion || RIOT_REGION,
    expiresAt: getSessionExpiryDate(expiresIn).toISOString(),
    createdAt: new Date().toISOString(),
  };

  writeSessionFile(session);

  return session;
}

async function startBrowserLogin() {
  if (activeLoginPromise) {
    return activeLoginPromise;
  }

  activeLoginPromise = (async () => {
    const state = crypto.randomUUID();
    const authorizeUrl = createAuthorizeUrl(state);

    try {
      await openBrowser(authorizeUrl);
    } catch (error) {
      console.error(`[auth] ${error.message}`);
    }

    const redirectInput = await promptForRedirectUrl(authorizeUrl);
    const { accessToken, idToken, expiresIn, state: returnedState } =
      parseRedirectInput(redirectInput);

    if (!accessToken || !expiresIn) {
      throw new Error(
        "Riot did not return an access token. Make sure you pasted the URL containing #access_token=...",
      );
    }

    if (returnedState !== state) {
      throw new Error("Login state mismatch. Please retry the login flow.");
    }

    return createAuthenticatedSession(accessToken, idToken, expiresIn);
  })().finally(() => {
    activeLoginPromise = null;
  });

  return activeLoginPromise;
}

async function getClientVersion() {
  try {
    const response = await axios.get(VERSION_URL, {
      headers: { "User-Agent": "Mozilla/5.0" },
    });

    if (!response.data?.data?.riotClientVersion) {
      throw new Error("Version endpoint did not include riotClientVersion.");
    }

    return response.data.data.riotClientVersion;
  } catch (error) {
    throw new Error(`Failed to fetch Riot client version: ${error.message}`);
  }
}

async function getStorefront(accessToken, entitlementsToken, puuid, region) {
  const clientVersion = await getClientVersion();
  const headers = {
    Authorization: `Bearer ${accessToken}`,
    "X-Riot-Entitlements-JWT": entitlementsToken,
    "X-Riot-ClientVersion": clientVersion,
    "X-Riot-ClientPlatform": PLATFORM_DATA,
    "User-Agent": "ShooterGame/13 Windows/10.0.19045.1.256.64bit",
    "Content-Type": "application/json",
  };

  try {
    const response = await axios.post(
      `https://pd.${region}.a.pvp.net/store/v3/storefront/${puuid}`,
      {},
      { headers },
    );

    return response.data;
  } catch (error) {
    if (error.response?.status !== 404 && error.response?.status !== 405) {
      throw new Error(`Failed to fetch Valorant storefront v3: ${error.message}`);
    }
  }

  try {
    const response = await axios.get(
      `https://pd.${region}.a.pvp.net/store/v2/storefront/${puuid}`,
      { headers },
    );

    return response.data;
  } catch (error) {
    const status = error.response?.status ? ` (${error.response.status})` : "";
    throw new Error(
      `Failed to fetch Valorant storefront v2 after v3 fallback${status}: ${error.message}`,
    );
  }
}

async function getSkinLevel(uuid) {
  try {
    const response = await axios.get(`${SKIN_LEVEL_URL}/${uuid}`, {
      headers: { "User-Agent": "Mozilla/5.0" },
    });

    return {
      name: response.data?.data?.displayName || uuid,
      icon:
        response.data?.data?.displayIcon ||
        response.data?.data?.fullRender ||
        null,
    };
  } catch (error) {
    throw new Error(`Failed to resolve skin ${uuid}: ${error.message}`);
  }
}

function getOfferCostMap(offers = []) {
  return new Map(
    offers.map((offer) => [
      offer.OfferID,
      offer.Cost?.[VP_CURRENCY_ID] ?? Object.values(offer.Cost || {})[0] ?? "N/A",
    ]),
  );
}

function getDailyOfferCostMap(storefront) {
  return getOfferCostMap(
    storefront?.SkinsPanelLayout?.SingleItemStoreOffers || storefront?.Offers || [],
  );
}

function getRequiredSession() {
  const session = getStoredSession();

  if (!session) {
    throw new Error(
      'No Riot session found. Run "npm run login" to authenticate in your browser.',
    );
  }

  if (!isSessionValid(session)) {
    throw new Error(
      'Your Riot session has expired. Run "npm run login" again to refresh it.',
    );
  }

  return session;
}

async function getDailyShop() {
  try {
    const session = getRequiredSession();
    const storefront = await getStorefront(
      session.accessToken,
      session.entitlementsToken,
      session.puuid,
      session.region || RIOT_REGION,
    );

    const offerIds = storefront?.SkinsPanelLayout?.SingleItemOffers;
    const remainingSeconds =
      storefront?.SkinsPanelLayout?.SingleItemOffersRemainingDurationInSeconds;

    if (!Array.isArray(offerIds) || offerIds.length === 0) {
      throw new Error("Storefront did not return any daily shop offers.");
    }

    const offerCostMap = getDailyOfferCostMap(storefront);
    const skins = await Promise.all(
      offerIds.map(async (uuid) => {
        const skin = await getSkinLevel(uuid);

        return {
          uuid,
          name: skin.name,
          icon: skin.icon,
          cost: offerCostMap.get(uuid) ?? "N/A",
        };
      }),
    );

    return {
      username: session.username,
      accountLabel: session.accountLabel,
      puuid: session.puuid,
      region: session.region || RIOT_REGION,
      remainingSeconds,
      skins,
      expiresAt: session.expiresAt,
    };
  } catch (error) {
    console.error("[valorant] Daily shop fetch failed:", error);
    throw error;
  }
}

module.exports = {
  getDailyShop,
  getStoredSession,
  isSessionValid,
  startBrowserLogin,
};
