import { eq } from 'drizzle-orm';
import type { Database } from '../db';
import { users } from '../db/schema';

export type UserRole = 'investor' | 'operator';

export interface User {
  publicKey: string;
  email: string | null;
  role: UserRole;
}

export interface UserRepository {
  findByPublicKey(publicKey: string): Promise<User | null>;
  /** Returns the existing user, or registers the key as an investor on first sign-in. */
  ensure(publicKey: string): Promise<User>;
  setRole(publicKey: string, role: UserRole): Promise<User>;
}

export class DrizzleUserRepository implements UserRepository {
  constructor(private readonly db: Database) {}

  async findByPublicKey(publicKey: string): Promise<User | null> {
    const [row] = await this.db.select().from(users).where(eq(users.publicKey, publicKey)).limit(1);
    return row ? { publicKey: row.publicKey, email: row.email, role: row.role } : null;
  }

  async ensure(publicKey: string): Promise<User> {
    await this.db.insert(users).values({ publicKey }).onConflictDoNothing();
    const user = await this.findByPublicKey(publicKey);
    if (!user) throw new Error(`Failed to register user ${publicKey}`);
    return user;
  }

  async setRole(publicKey: string, role: UserRole): Promise<User> {
    const [row] = await this.db
      .insert(users)
      .values({ publicKey, role })
      .onConflictDoUpdate({ target: users.publicKey, set: { role, updatedAt: new Date() } })
      .returning();
    return { publicKey: row!.publicKey, email: row!.email, role: row!.role };
  }
}

export class InMemoryUserRepository implements UserRepository {
  private readonly users = new Map<string, User>();

  async findByPublicKey(publicKey: string): Promise<User | null> {
    return this.users.get(publicKey) ?? null;
  }

  async ensure(publicKey: string): Promise<User> {
    const existing = this.users.get(publicKey);
    if (existing) return existing;
    const user: User = { publicKey, email: null, role: 'investor' };
    this.users.set(publicKey, user);
    return user;
  }

  async setRole(publicKey: string, role: UserRole): Promise<User> {
    const user = { ...(await this.ensure(publicKey)), role };
    this.users.set(publicKey, user);
    return user;
  }
}
