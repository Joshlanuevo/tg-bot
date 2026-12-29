import { Bot, InlineKeyboard } from 'grammy';
import { config } from './config.js';

export const bot = new Bot(config.bot.token());

bot.command('start', async (ctx) => {
  const keyboard = new InlineKeyboard().webApp('Open app', config.bot.webAppUrl);
  await ctx.reply('Welcome to JM Bot 👋', { reply_markup: keyboard });
});

bot.command('ping', (ctx) => ctx.reply('pong'));

bot.catch((err) => {
  console.error('[bot] error for update', err.ctx.update.update_id, err.error);
});
