import { Router } from "express";
import bcrypt from "bcryptjs";
import { RegisterSchema, LoginSchema } from "./types.js";
import { signAccessToken } from "./jwt.js";
import prisma from "../db/db.js";
import { requireAuth } from "./middleware.js";

const router = Router();

router.post("/register", async (req, res) => {
  const parse = RegisterSchema.safeParse(req.body);
  if (!parse.success) return res.status(400).json({ error: parse.error.flatten() });
  const { email, password, name } = parse.data;

  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing) return res.status(409).json({ error: "Email already in use" });

  const passwordHash = await bcrypt.hash(password, 10);
  const user = await prisma.user.create({ data: { email, name, password: passwordHash } });
  return res.status(201).json({ id: user.id, email: user.email, name: user.name });
});

router.post("/login", async (req, res) => {
  const parse = LoginSchema.safeParse(req.body);
  if (!parse.success) return res.status(400).json({ error: parse.error.flatten() });
  const { email, password } = parse.data;

  const user = await prisma.user.findUnique({ where: { email } });
  if (!user) return res.status(401).json({ error: "Invalid credentials" });

  const ok = await bcrypt.compare(password, user.password);
  if (!ok) return res.status(401).json({ error: "Invalid credentials" });

  const token = signAccessToken({ sub: user.id, email: user.email });
  return res.json({ accessToken: token });
});

router.get("/me", requireAuth, async (req, res) => {
  const user = await prisma.user.findUnique({ where: { id: req.userId } });
  if (!user) return res.status(404).json({ error: "Not found" });
  return res.json({ id: user.id, email: user.email, name: user.name });
});

export default router;


