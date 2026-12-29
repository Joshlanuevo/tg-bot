import { Bot, InlineKeyboard } from 'grammy';
import { config } from './config.js';

export const bot = new Bot(config.bot.token());

/**
 * Telegram only accepts HTTPS links on a Web App button, so a plain
 * http://localhost dev URL would make the whole reply fail. Fall back to a
 * plain message until a public HTTPS URL is configured.
 */
const webAppUrl = config.bot.webAppUrl;
const canOpenWebApp = webAppUrl.startsWith('https://');

bot.command('start', async (ctx) => {
  if (!canOpenWebApp) {
    await ctx.reply(
      'Welcome to JM Bot 👋\n\n' +
        'The Mini App needs a public HTTPS URL, so the button is hidden in local development. ' +
        'Set WEBAPP_URL in backend/.env to an https:// address to enable it.'
    );
    return;
  }

  await ctx.reply('Welcome to JM Bot 👋', {
    reply_markup: new InlineKeyboard().webApp('Open app', webAppUrl),
  });
});

bot.command('ping', (ctx) => ctx.reply('pong'));

bot.catch((err) => {
  console.error('[bot] error on update', err.ctx.update.update_id, err.error);
});
