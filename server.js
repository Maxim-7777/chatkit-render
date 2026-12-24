import express from "express";
import { chat } from "./wattson.js";

const app = express();
app.use(express.json({ limit: "60kb" }));
app.use(express.static("public"));

if (!process.env.OPENAI_API_KEY) {
  console.error("Missing env var: OPENAI_API_KEY");
}

app.post("/api/chat", chat);

const port = process.env.PORT || 10000;
app.listen(port, "0.0.0.0", () => {
  console.log(`Server running on ${port}`);
});
