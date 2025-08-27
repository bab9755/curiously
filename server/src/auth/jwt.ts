import jwt, { type SignOptions } from "jsonwebtoken";

const JWT_SECRET = process.env.JWT_SECRET || "change-me";
const JWT_EXPIRES_IN = process.env.JWT_EXPIRES_IN || "15m";

export interface JwtPayload {
  sub: number;
  email: string;
}

export function signAccessToken(payload: JwtPayload): string {
  const options: SignOptions = { algorithm: "HS256", expiresIn: JWT_EXPIRES_IN as unknown as any };
  return jwt.sign(payload, JWT_SECRET as jwt.Secret, options);
}

export function verifyAccessToken(token: string): JwtPayload {
  return jwt.verify(token, JWT_SECRET as jwt.Secret) as unknown as JwtPayload;
}


