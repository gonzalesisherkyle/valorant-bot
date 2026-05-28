require("dotenv").config();

const cron = require("node-cron");
const {
  Client,
  GatewayIntentBits,
  EmbedBuilder,
  REST,
  Routes,
  SlashCommandBuilder,
} = require("discord.js");
const {
  getDailyShop,
  getStoredSession,
  isSessionValid,
  startBrowserLogin,
} = require("./valorant");

const DISCORD_TOKEN = process.env.DISCORD_TOKEN;
const DISCORD_CHANNEL_ID = process.env.DISCORD_CHANNEL_ID;
const CRON_SCHEDULE = process.env.CRON_SCHEDULE || "0 8 * * *";
const TIMEZONE = process.env.TIMEZONE || "Asia/Manila";
const BOT_TITLE = process.env.BOT_TITLE || "Valorant Daily Shop";
const IS_LOGIN_MODE = process.argv[2] === "login";

if (IS_LOGIN_MODE) {
  startBrowserLogin()
    .then((session) => {
      console.log(`[auth] Riot login complete for ${session.accountLabel}.`);
      process.exit(0);
    })
    .catch((error) => {
      console.error("[auth] Riot login failed:", error);
      process.exit(1);
    });
}

if (!IS_LOGIN_MODE && (!DISCORD_TOKEN || !DISCORD_CHANNEL_ID)) {
  console.error(
    "Missing DISCORD_TOKEN or DISCORD_CHANNEL_ID in your .env file.",
  );
  process.exit(1);
}

const client = new Client({
  intents: [GatewayIntentBits.Guilds],
});

function formatDuration(totalSeconds) {
  const seconds = Math.max(Number(totalSeconds) || 0, 0);
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);

  if (hours > 0) {
    return `${hours}h ${minutes}m`;
  }

  return `${minutes}m`;
}

function buildShopEmbeds(shop) {
  const embeds = [];
  const remaining = formatDuration(shop.remainingSeconds);

  const summaryEmbed = new EmbedBuilder()
    .setColor(0xfa4454)
    .setTitle(BOT_TITLE)
    .setDescription(
      [
        `Daily shop for **${shop.accountLabel || shop.username}**`,
        `Region: **${shop.region.toUpperCase()}**`,
        `Time remaining: **${remaining}**`,
      ].join("\n"),
    )
    .setTimestamp(new Date());

  if (shop.skins[0]?.icon) {
    summaryEmbed.setThumbnail(shop.skins[0].icon);
  }

  embeds.push(summaryEmbed);

  for (const skin of shop.skins) {
    const embed = new EmbedBuilder()
      .setColor(0x0f1923)
      .setTitle(skin.name)
      .addFields(
        { name: "VP Cost", value: `${skin.cost} VP`, inline: true },
        { name: "Time Remaining", value: remaining, inline: true },
      )
      .setFooter({ text: BOT_TITLE });

    if (skin.icon) {
      embed.setThumbnail(skin.icon);
    }

    embeds.push(embed);
  }

  return embeds;
}

async function postDailyShop(targetChannel) {
  try {
    const shop = await getDailyShop();
    const embeds = buildShopEmbeds(shop);

    await targetChannel.send({ embeds });

    console.log(
      `[shop] Posted ${shop.skins.length} skins to #${targetChannel.id} at ${new Date().toISOString()}`,
    );
  } catch (error) {
    console.error("[shop] Failed to fetch or post daily shop:", error);
  }
}

async function registerSlashCommands() {
  await client.application.fetch();

  const commands = [
    new SlashCommandBuilder()
      .setName("login")
      .setDescription("Open Riot login in your browser to refresh the bot session"),
    new SlashCommandBuilder()
      .setName("shop")
      .setDescription("Post the current Valorant daily shop"),
  ].map((command) => command.toJSON());

  const rest = new REST({ version: "10" }).setToken(DISCORD_TOKEN);

  await rest.put(Routes.applicationCommands(client.application.id), {
    body: commands,
  });

  console.log("[discord] Registered /login and /shop slash commands.");
}

client.once("ready", async () => {
  console.log(`[discord] Logged in as ${client.user.tag}`);

  try {
    await registerSlashCommands();
  } catch (error) {
    console.error("[discord] Failed to register slash commands:", error);
  }

  cron.schedule(
    CRON_SCHEDULE,
    async () => {
      try {
        const channel = await client.channels.fetch(DISCORD_CHANNEL_ID);

        if (!channel || !channel.isTextBased()) {
          console.error(
            `[cron] Channel ${DISCORD_CHANNEL_ID} was not found or is not text-based.`,
          );
          return;
        }

        await postDailyShop(channel);
      } catch (error) {
        console.error("[cron] Failed during scheduled shop post:", error);
      }
    },
    { timezone: TIMEZONE },
  );

  console.log(
    `[cron] Scheduled daily shop with "${CRON_SCHEDULE}" in timezone "${TIMEZONE}".`,
  );

  const session = getStoredSession();
  if (!session) {
    console.log(
      '[auth] No Riot session found yet. Run "/login" in Discord or "node bot.js login" in the terminal.',
    );
  } else if (!isSessionValid(session)) {
    console.log(
      '[auth] Riot session is expired. Run "/login" in Discord or "node bot.js login" in the terminal.',
    );
  } else {
    console.log(`[auth] Riot session loaded for ${session.accountLabel}.`);
  }
});

client.on("interactionCreate", async (interaction) => {
  if (!interaction.isChatInputCommand()) {
    return;
  }

  if (interaction.commandName === "login") {
    await interaction.reply({
      content:
        "Opening Riot login in your default browser. After logging in, paste the final playvalorant.com/opt_in URL into the bot terminal.",
      ephemeral: true,
    });

    startBrowserLogin()
      .then(async (session) => {
        await interaction.followUp({
          content: `Riot login complete for ${session.accountLabel}. You can use /shop now.`,
          ephemeral: true,
        });
      })
      .catch(async (error) => {
        console.error("[slash] Failed to complete /login:", error);
        await interaction.followUp({
          content: `Riot login failed: ${error.message}`,
          ephemeral: true,
        });
      });

    return;
  }

  if (interaction.commandName !== "shop") {
    return;
  }

  await interaction.deferReply();

  try {
    const shop = await getDailyShop();
    const embeds = buildShopEmbeds(shop);

    await interaction.editReply({ embeds });
  } catch (error) {
    console.error("[slash] Failed to handle /shop:", error);

    const message =
      "I couldn't fetch the Valorant shop right now. Check the bot logs for details.";

    if (interaction.deferred || interaction.replied) {
      await interaction.editReply({ content: message });
    } else {
      await interaction.reply({ content: message, ephemeral: true });
    }
  }
});

client.on("error", (error) => {
  console.error("[discord] Client error:", error);
});

process.on("unhandledRejection", (error) => {
  console.error("[process] Unhandled promise rejection:", error);
});

process.on("uncaughtException", (error) => {
  console.error("[process] Uncaught exception:", error);
});

if (!IS_LOGIN_MODE) {
  client.login(DISCORD_TOKEN).catch((error) => {
    console.error("[discord] Login failed:", error);
    process.exit(1);
  });
}
