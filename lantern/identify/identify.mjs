// Photo identification for the browser app, using the visitor's own Claude API key.
// Bundled with the official SDK into lantern/site/vendor/identify.js by build-identify.sh.
// The key comes from the visitor, is kept only in their browser, and requests go
// straight from their browser to the Claude API. No owner key, no server.
import Anthropic from "@anthropic-ai/sdk";

export const MODELS = [
  { id: "claude-opus-5-5", label: "Claude Opus 5.5 (most accurate)", perPiece: "about $0.06–0.08 per piece" },
  { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5", perPiece: "about $0.03–0.04 per piece" },
  { id: "claude-haiku-5-5", label: "Claude Haiku 5.5 (cheapest)", perPiece: "under $0.01 per piece" },
];

const CATEGORIES = ["t-shirt", "button-up", "polo", "hoodie", "crewneck", "jacket", "hat", "shorts"];
const str = d => ({ type: "string", description: d });
const SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["category", "brand", "size", "colorway", "material", "graphic", "tag_text", "est_era",
    "condition_grade", "condition_notes", "confidence", "needs_review", "review_reason"],
  properties: {
    category: { type: "string", enum: CATEGORIES },
    brand: str("Brand exactly as the label shows it. Empty if no brand label is visible."),
    size: str("Size exactly as the size tag shows it. Empty if no size tag is visible."),
    colorway: str("Main colour(s), e.g. 'navy with white stripes'."),
    material: str("Fiber content exactly as the fiber tag reads. Empty if not visible."),
    graphic: str("Logo, print, pattern or embroidery, described plainly. Empty if plain."),
    tag_text: str("Everything legible on the tags, verbatim, parts separated by ' / ' (brand, size, fiber, country, RN/CA numbers, care, copyright year)."),
    est_era: str("Era only if the tags support it (label style, RN number, country, copyright year). Empty otherwise."),
    condition_grade: { type: "string", enum: ["", "Mint", "Near Mint", "Signs of Wear", "Significant Wear"] },
    condition_notes: str("Visible flaws or notable condition details. Empty if none visible."),
    confidence: { type: "string", enum: ["high", "medium", "low"] },
    needs_review: { type: "boolean" },
    review_reason: str("Why a person should check this piece (missing tag, unreadable text, conflicting details). Empty if needs_review is false."),
  },
};

const PROMPT = `These photos show one second-hand clothing item: usually an overhead shot plus close-ups of its tags.
Record only what the photos show. Read tag text exactly as printed. If something isn't visible, leave that field empty instead of inferring it from the garment's style; a reseller will list it under whatever you write.
Set needs_review to true and give the reason whenever a tag is missing, text is unreadable, or details conflict.
condition_grade: Mint = new or unworn; Near Mint = barely worn; Signs of Wear = normal use; Significant Wear = obvious flaws. Leave it empty if the photos don't show enough to judge.`;

const blobToBase64 = blob => new Promise((res, rej) => {
  const fr = new FileReader();
  fr.onload = () => res(String(fr.result).split(",")[1]);
  fr.onerror = () => rej(fr.error);
  fr.readAsDataURL(blob);
});

export function makeIdentifier({ apiKey, model }) {
  const client = new Anthropic({ apiKey, dangerouslyAllowBrowser: true });
  const usesFallback = model !== "claude-haiku-5-5"; // server-side fallbacks aren't offered for Haiku
  return {
    name: model,
    async identify(photos) {
      const images = [];
      for (const p of photos.slice(0, 6)) {
        images.push({ type: "image", source: { type: "base64", media_type: p.type || "image/jpeg", data: await blobToBase64(p) } });
      }
      let response;
      try {
        response = await client.beta.messages.create({
          model,
          max_tokens: 16000,
          ...(usesFallback ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" } : {}),
          output_config: { format: { type: "json_schema", schema: SCHEMA } },
          messages: [{ role: "user", content: [...images, { type: "text", text: PROMPT }] }],
        });
      } catch (error) {
        if (error instanceof Anthropic.AuthenticationError) throw new Error("The API key was rejected. Check it in Data, then Photo ID settings.");
        if (error instanceof Anthropic.PermissionDeniedError) throw new Error("This API key isn't allowed to use that model.");
        if (error instanceof Anthropic.RateLimitError) throw new Error("Rate limited by the Claude API. Wait a moment and try again.");
        if (error instanceof Anthropic.BadRequestError) throw new Error("The Claude API rejected the request: " + error.message);
        if (error instanceof Anthropic.APIError) throw new Error(`Claude API error ${error.status ?? ""}: ${error.message}`);
        throw new Error("Couldn't reach the Claude API. Check your connection.");
      }
      if (response.stop_reason === "refusal") throw new Error("Claude declined to identify these photos.");
      if (response.stop_reason === "max_tokens") throw new Error("The answer was cut off. Try fewer photos.");
      const text = response.content.filter(b => b.type === "text").map(b => b.text).join("");
      let f;
      try { f = JSON.parse(text); } catch (e) { throw new Error("Claude's answer couldn't be read. Try again."); }
      const notes = [f.condition_notes, f.needs_review && f.review_reason ? "Check: " + f.review_reason : ""].filter(Boolean).join(" ");
      return {
        category: f.category, brand: f.brand, size: f.size, colorway: f.colorway, material: f.material,
        graphic: f.graphic, tag_text: f.tag_text, est_era: f.est_era, condition_grade: f.condition_grade,
        condition_notes: notes, confidence: f.confidence, needs_review: f.needs_review ? "1" : "0",
      };
    },
  };
}
