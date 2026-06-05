import bcrypt from 'bcrypt';
import type { User } from '@kanban/domain';
import {
  insertUser,
  selectUserById,
  selectUserByUsername,
  withConnection,
  type ConnectionPool,
} from './repository.js';
import { seedManagementDefaults } from './managementSeed.js';

export interface SeedAdminOptions {
  username?: string;
  password?: string;
  displayName?: string;
}

const DEFAULT_ADMIN = {
  id: 'user-admin',
  username: 'admin',
  password: 'admin123',
  displayName: 'Admin',
} as const;

/**
 * Ensures a local admin user exists so the development app is immediately
 * usable after Docker/MySQL starts. Existing users are left unchanged.
 */
export async function seedAdminUser(
  pool: ConnectionPool,
  options: SeedAdminOptions = {},
): Promise<{ created: boolean; username: string; password: string }> {
  const username = options.username ?? DEFAULT_ADMIN.username;
  const password = options.password ?? DEFAULT_ADMIN.password;
  const displayName = options.displayName ?? DEFAULT_ADMIN.displayName;

  await seedManagementDefaults(pool);

  return withConnection(pool, async (conn) => {
    const existingByUsername = await selectUserByUsername(conn, username);
    const existingById = await selectUserById(conn, DEFAULT_ADMIN.id);
    if (existingByUsername !== undefined || existingById !== undefined) {
      const existingUser = existingByUsername ?? existingById;
      if (existingUser !== undefined) {
        await conn.execute(`INSERT IGNORE INTO \`user_role\` (\`user_id\`,\`role_id\`) VALUES (:userId, 'role-admin')`, { userId: existingUser.id });
      }
      return { created: false, username, password };
    }

    const user: User = {
      id: DEFAULT_ADMIN.id,
      username,
      displayName,
      passwordHash: await bcrypt.hash(password, 10),
    };
    await insertUser(conn, user);
    await conn.execute(`INSERT IGNORE INTO \`user_role\` (\`user_id\`,\`role_id\`) VALUES (:userId, 'role-admin')`, { userId: user.id });
    await seedManagementDefaults(pool);
    return { created: true, username, password };
  });
}
