import { pool } from '../db.js';
import type { TelegramUser } from '../auth/initData.js';

export type AppUser = {
  id: number;
  telegramId: number;
  username: string | null;
  firstName: string;
  lastName: string | null;
  photoUrl: string | null;
  status: 'active' | 'suspended' | 'deleted';
  role: string;
  permissions: string[];
};

/** Creates the user on first sight, refreshes their Telegram profile after that. */
export async function upsertFromTelegram(tg: TelegramUser): Promise<number> {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();

    await conn.execute(
      `INSERT INTO users
         (telegram_id, username, first_name, last_name, language_code, is_premium, photo_url, last_seen_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, NOW())
       ON DUPLICATE KEY UPDATE
         username      = VALUES(username),
         first_name    = VALUES(first_name),
         last_name     = VALUES(last_name),
         language_code = VALUES(language_code),
         is_premium    = VALUES(is_premium),
         photo_url     = VALUES(photo_url),
         last_seen_at  = NOW()`,
      [
        tg.id,
        tg.username ?? null,
        tg.first_name,
        tg.last_name ?? null,
        tg.language_code ?? null,
        tg.is_premium ? 1 : 0,
        tg.photo_url ?? null,
      ]
    );

    const [rows] = await conn.execute<any[]>('SELECT id FROM users WHERE telegram_id = ?', [tg.id]);
    const userId = rows[0].id as number;

    // Everyone starts as 'user'; existing assignments are left alone.
    await conn.execute(
      `INSERT IGNORE INTO user_roles (user_id, role_id)
       SELECT ?, id FROM roles WHERE slug = 'user'`,
      [userId]
    );

    await conn.commit();
    return userId;
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}

export async function findById(userId: number): Promise<AppUser | null> {
  const [rows] = await pool.execute<any[]>(
    `SELECT u.id, u.telegram_id, u.username, u.first_name, u.last_name,
            u.photo_url, u.status,
            COALESCE(MAX(r.slug), 'user') AS role,
            GROUP_CONCAT(DISTINCT p.slug) AS perms
     FROM users u
     LEFT JOIN user_roles ur       ON ur.user_id = u.id
     LEFT JOIN roles r             ON r.id = ur.role_id
     LEFT JOIN role_permissions rp ON rp.role_id = r.id
     LEFT JOIN permissions p       ON p.id = rp.permission_id
     WHERE u.id = ?
     GROUP BY u.id`,
    [userId]
  );
  if (rows.length === 0) return null;

  const r = rows[0];
  return {
    id: r.id,
    telegramId: Number(r.telegram_id),
    username: r.username,
    firstName: r.first_name,
    lastName: r.last_name,
    photoUrl: r.photo_url,
    status: r.status,
    role: r.role,
    permissions: r.perms ? String(r.perms).split(',') : [],
  };
}
