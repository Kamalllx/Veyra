import { Schema, model, type Types } from 'mongoose';
import { ROLES, type Role } from '@veyra/contracts';

export interface OrgDoc {
  _id: Types.ObjectId;
  name: string;
  slug: string;
  createdAt: Date;
}

const orgSchema = new Schema<OrgDoc>(
  {
    name: { type: String, required: true },
    slug: { type: String, required: true, unique: true },
  },
  { timestamps: { createdAt: true, updatedAt: false }, versionKey: false },
);
export const Org = model<OrgDoc>('Org', orgSchema, 'orgs');

export interface UserDoc {
  _id: Types.ObjectId;
  orgId: Types.ObjectId;
  email: string;
  name: string;
  role: Role;
  warehouseIds: Types.ObjectId[];
  passwordHash: string;
  active: boolean;
  version: number;
  lastLoginAt?: Date;
  failedLogins: number;
  lockedUntil?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const userSchema = new Schema<UserDoc>(
  {
    orgId: { type: Schema.Types.ObjectId, required: true },
    email: { type: String, required: true, lowercase: true, trim: true },
    name: { type: String, required: true },
    role: { type: String, enum: ROLES, required: true },
    warehouseIds: { type: [Schema.Types.ObjectId], default: [] },
    passwordHash: { type: String, required: true, select: false },
    active: { type: Boolean, default: true },
    version: { type: Number, default: 0 },
    lastLoginAt: Date,
    failedLogins: { type: Number, default: 0 },
    lockedUntil: Date,
  },
  { timestamps: true, versionKey: false },
);
userSchema.index({ email: 1 }, { unique: true });
userSchema.index({ orgId: 1, role: 1 });
export const User = model<UserDoc>('User', userSchema, 'users');

export interface SessionDoc {
  _id: Types.ObjectId;
  orgId: Types.ObjectId;
  userId: Types.ObjectId;
  tokenHash: string;
  csrfToken: string;
  expiresAt: Date;
  lastSeenAt: Date;
  ip?: string;
  userAgent?: string;
  createdAt: Date;
}

const sessionSchema = new Schema<SessionDoc>(
  {
    orgId: { type: Schema.Types.ObjectId, required: true },
    userId: { type: Schema.Types.ObjectId, required: true },
    tokenHash: { type: String, required: true },
    csrfToken: { type: String, required: true },
    expiresAt: { type: Date, required: true },
    lastSeenAt: { type: Date, required: true },
    ip: String,
    userAgent: String,
  },
  { timestamps: { createdAt: true, updatedAt: false }, versionKey: false },
);
sessionSchema.index({ tokenHash: 1 }, { unique: true });
sessionSchema.index({ userId: 1 });
sessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
export const Session = model<SessionDoc>('Session', sessionSchema, 'sessions');
