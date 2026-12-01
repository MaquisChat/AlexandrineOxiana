/**
 * FR-665 (R389 a): whether cleaning an address REMOVED a user name, a password or a secret-named parameter — the one
 * thing a capture job remembers of what was removed (never the removed text), so that its failure can say why.
 */
import { describe, expect, it } from "vitest";
import { HELD_SECRET_NOTE, addressHeldSecret, classifyUrl } from "../index.js";

describe("addressHeldSecret (FR-665)", () => {
  it("true when a user name, a password or a secret-named parameter was removed", () => {
    for (const u of [
      "https://ana:hunter2@www.youtube.com/watch?v=dQw4w9WgXcQ",
      "https://ana@www.instagram.com/p/Cabc123/",
      "https://www.youtube.com/watch?v=dQw4w9WgXcQ&access_token=abc",
      "https://www.tiktok.com/@someone?api_key=k1",
      "https://ex.example.org/a?token=aB3dE5fG7hJ9kL1mN3pQ5rS7tU9&id=5",
      "https://ex.example.org/app;jsessionid=0123456789ABCDEF0123456789ABCDEF/x",
      "https://www.youtube.com/@channel?X-Amz-Signature=abc",
      "ftp://ana:pw@files.example.org/a",
      "http://ana:pw@exa mple.org/x",
    ]) {
      expect(addressHeldSecret(u), u).toBe(true);
      // and the stored address indeed lost it
      expect(classifyUrl(u).canonicalUrl, u).not.toMatch(/hunter2|ana[:@]|access_token|api_key|aB3dE5|jsessionid|Signature/u);
    }
  });

  it("false when nothing secret was removed (tracking, a fragment, ordinary parameters, a short form)", () => {
    for (const u of [
      "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
      "https://youtu.be/dQw4w9WgXcQ?si=abcdef",
      "https://www.youtube.com/watch?v=dQw4w9WgXcQ&utm_source=x#t=10",
      "https://ex.example.org/a?token=abc&id=5",
      "https://ex.example.org/a?code=CS101&session=12",
      "https://www.instagram.com/p/Cabc123/?igsh=xyz",
      "",
      "plain words",
    ]) {
      expect(addressHeldSecret(u), u).toBe(false);
    }
  });

  it("the sentence a failed capture of such an address is followed by", () => {
    expect(HELD_SECRET_NOTE).toBe(
      "This address held a sign-in token or a password, which the app does not keep. Open the page in your own browser and save it with the browser extension instead.",
    );
  });
});
