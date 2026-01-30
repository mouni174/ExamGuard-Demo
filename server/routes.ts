
import type { Express, Request, Response } from "express";
import type { Server } from "node:http";
import dotenv from "dotenv";
import fetch from "node-fetch";
dotenv.config();

export async function registerRoutes(
  httpServer: Server,
  app: Express
): Promise<Server> {
  // put application routes here
  // prefix all routes with /api

  // use storage to perform CRUD operations on the storage interface
  // e.g. storage.insertUser(user) or storage.getUserByUsername(username)

  // Example Gemini API proxy route
  app.post("/api/gemini", async (req: Request, res: Response) => {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      return res.status(500).json({ error: "Gemini API key not set" });
    }
    try {
      // Example: Forward request to Gemini API (replace URL and body as needed)
      const geminiRes = await fetch("https://api.gemini.com/v1/some-endpoint", {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(req.body),
      });
      const data = await geminiRes.json();
      res.json(data);
    } catch (err) {
      if (err instanceof Error) {
        res.status(500).json({ error: err.message });
      } else {
        res.status(500).json({ error: "Failed to connect to Gemini API" });
      }
    }
  });

  return httpServer;
}
