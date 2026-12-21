/**
 * A vendor's mark, when nobody drew one.
 *
 * The official UI asks for each provider's and plugin's logo at
 * `/icons/<id>.svg`, and its own assets carry the vendors it ships with. The
 * marketplace has a hundred more names than that, and a card with no picture is
 * a row of text: so a mark is drawn here — the name's first letter on a colour
 * of its own, taken from the name itself so the same vendor is always the same
 * colour. A vendor whose own logo the assets carry is served that instead, by
 * the CDN, before the function ever sees the request.
 */

/** A hash of the name, so a vendor's colour never moves between requests. */
function hueOf(id: string): number {
  let hash = 0;
  for (let at = 0; at < id.length; at += 1) hash = (hash * 31 + id.charCodeAt(at)) % 360;
  return hash;
}

/** The letter a mark shows: the first that is a letter or a digit. */
function letterOf(id: string): string {
  const clean = id.replace(/^(?:opencode|magpie)-/, "").replace(/[-_]+/g, " ").trim();
  const first = /[A-Za-z0-9\u4e00-\u9fff]/.exec(clean);
  return (first ? first[0] : "?").toUpperCase();
}

/**
 * The SVG a card draws for a name that has no picture of its own.
 *
 * The window draws a logo as a mask (`--i: url(/icons/<id>.svg)`), so what
 * matters is the picture's alpha, not its colour: the mark is the name's first
 * letter, and a rounded frame around it, in opaque ink on nothing. Drawn as a
 * mask it reads as a letter in the window's own ink; drawn as an image it reads
 * as the same letter in white.
 */
export function letterMark(id: string): string {
  const letter = letterOf(id);
  void hueOf;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" width="48" height="48" role="img" aria-label="${letter}">
<rect x="3" y="3" width="42" height="42" rx="10" fill="none" stroke="#fff" stroke-width="2.5" opacity="0.85"/>
<text x="24" y="32" text-anchor="middle" font-family="-apple-system,BlinkMacSystemFont,'Segoe UI',system-ui,sans-serif" font-size="22" font-weight="600" fill="#fff">${letter}</text>
</svg>`;
}

/** A mark as the answer a browser gets, with the cache a logo is worth. */
export function markResponse(id: string): Response {
  return new Response(letterMark(id), {
    status: 200,
    headers: {
      "content-type": "image/svg+xml",
      "cache-control": "public, max-age=86400",
    },
  });
}
