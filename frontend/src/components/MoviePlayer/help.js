
// src/extractors/vidmoly.js
var vidmoly_default;
var init_vidmoly = __esm({
  "src/extractors/vidmoly.js"() {
    init_lib();
    vidmoly_default = {
      id: "vidmoly",
      match: (url) => /vidmoly/i.test(url),
      normalize(url) {
        const host = (/https?:\/\/([^/]+)/i.exec(url) || [, "vidmoly.net"])[1];
        const path = url.replace(/^https?:\/\/[^/]+/i, "");
        const code = (/\/(?:embed-|w\/|d\/|v\/|e\/)?([A-Za-z0-9]{6,})/i.exec(path) || [])[1];
        return code ? `https://${host}/embed-${code}.html` : url;
      },
      async resolve(url, { referer } = {}) {
        const host = (/https?:\/\/([^/]+)/i.exec(url) || [, "vidmoly.net"])[1];
        const code = (/\/embed-([A-Za-z0-9]+)/i.exec(url) || [, ""])[1];
        const data = await getTextCF(url, { referer, headers: { cookie: "cf_turnstile_demo_pass_" + code + "=1" } });
        if (/\/notice\.php|This video (not found|was deleted|is no longer)/i.test(data)) return { streams: [], error: "dead" };
        if (data.includes(">Security Check<")) return { streams: [], error: "needs_browser" };
        let u = single(data, "sources:.*?file:.*?'(.*?)'.*?,") || single(data, 'sources:.*?file:.*?"(.*?)".*?,');
        if (!u) {
          const packed = single(data, `<script type=["']text/javascript["']>(eval.*?)<\/script>`);
          let d = data;
          if (packed) {
            try {
              d = unpack(packed);
            } catch {
            }
          }
          const bloque = single(d, "sources:\\s*\\[(.*?)\\]");
          u = single(bloque, `file:\\s*["']([^"']+)`);
        }
        if (!u) u = single(data, `(https?://[^"'\\s]+\\.m3u8[^"'\\s]*)`);
        if (!u) return { streams: [], error: "needs_browser" };
        const origin = "https://" + host;
        return { streams: [{ url: u, kind: "hls", server: "vidmoly", referer: origin + "/", headers: { Referer: origin + "/", Origin: origin } }] };
      }
    };
  }
});



// src/extractors/vidoza.js
var vidoza_default;
var init_vidoza = __esm({
  "src/extractors/vidoza.js"() {
    init_lib();
    vidoza_default = {
      id: "vidoza",
      match: (url) => /vidoza|videzz/i.test(url),
      async resolve(url) {
        const p = url.replace(/%7B/g, "").replace(/%7D/g, "");
        const data = await getTextCF(p);
        if (/Page not found|File was deleted/i.test(data)) return { streams: [], error: "dead" };
        if (/processing|Video encoding error/i.test(data)) return { streams: [], error: "upstream_error" };
        let s = single(data, "sourcesCode\\s*:\\s*(\\[\\{.*?\\}\\])");
        s = s.replace(/src:/g, '"src":').replace(/file:/g, '"file":').replace(/type:/g, '"type":').replace(/label:/g, '"label":').replace(/res:/g, '"res":');
        const streams = [];
        try {
          for (const e of JSON.parse(s)) {
            const u = e.src || e.file;
            if (u) streams.push({ url: u, kind: streamKind(u), quality: e.label || e.res || void 0, server: "vidoza" });
          }
        } catch {
        }
        streams.reverse();
        return streams.length ? { streams } : { streams: [], error: "no_streams" };
      }
    };
  }
});


// src/extractors/mixdrop.js
var RE7, mixdrop_default;
var init_mixdrop = __esm({
  "src/extractors/mixdrop.js"() {
    init_lib();
    RE7 = /\b(?:mi+x+dro{1,2}ps?|m1xdrop|mxdrop|mxcontent|mixdrp|mixdropjmk|md3b0j6hj|mdbekjwqa|md[3bfyz][a-z0-9]{5,})\b/i;
    mixdrop_default = {
      id: "mixdrop",
      match: (url) => RE7.test(url),
      // mixdrop.is is for sale (a parking page, 2026-11-24); the same id answers on mixdrop.top.
      normalize: (url) => url.replace("/f/", "/e/").replace(/\/\/(?:www\.)?mixdrop\.is\//i, "//mixdrop.top/"),
      async resolve(url) {
        let data = await getTextCF(url);
        const loc = single(data, 'window\\.location\\s*=\\s*"([^"]+)"');
        if (loc) {
          try {
            data = await getTextCF(new URL(loc, url).href);
          } catch {
          }
        }
        if (/>WE ARE SORRY<\/h2>|404 Not Found|File not found|has been removed|no longer available/i.test(data)) return { streams: [], error: "dead" };
        let media = "";
        try {
          for (const pack of multi(data, "(eval.*?)<\/script>")) {
            const up = String(unpack(pack) || "");
            for (const v of multi(up, 'MDCore\\.\\w+\\s*=\\s*"([^"]+)"')) {
              if (/\.mp4/i.test(v)) {
                media = v;
                break;
              }
            }
            if (media) break;
          }
        } catch {
        }
        if (!media) return { streams: [], error: "needs_browser" };
        if (!/^https?:/i.test(media)) media = "https:" + media;
        return { streams: [{ url: media, kind: streamKind(media), server: "mixdrop", referer: url }] };
      }
    };
  }
});


// src/extractors/gamovideo.js
var RE10, gamovideo_default;
var init_gamovideo = __esm({
  "src/extractors/gamovideo.js"() {
    init_lib();
    RE10 = /\bgamovideo\b/i;
    gamovideo_default = {
      id: "gamovideo",
      match: (url) => RE10.test(url),
      async resolve(url) {
        const data = await getTextCF(url, { referer: "https://gamovideo.com/" });
        let file = "";
        try {
          file = single(String(unpack(data) || ""), 'file:\\s*"([^"]+)"');
        } catch {
        }
        if (!file) file = single(data, 'file:\\s*"([^"]+)"');
        if (!file) {
          if (/File (was deleted|not found|is no longer)|not found|has been removed|404 Not Found/i.test(data)) return { streams: [], error: "dead" };
          return { streams: [], error: "needs_browser" };
        }
        return { streams: [{ url: file, kind: streamKind(file), server: "gamovideo", referer: "https://gamovideo.com/" }] };
      }
    };
  }
});



//curl -sS \
//  'https://hd.plavio.site/u/e_ejStIQBBYRm-drHKRRIQ/manifest.json/../stream/movie/tt0133093.json' \
//  -H 'Accept: application/json' \
//  | python3 -m json.tool
//
//
//  MANIFEST='https://hd.plavio.site/u/e_ejStIQBBYRm-drHKRRIQ/manifest.json'
//
//STREAM_URL="${MANIFEST%/manifest.json}/stream/movie/tt0133093.json"
//
//curl -fsS "$STREAM_URL" -o /tmp/plavio-matrix.json
//
//URL=$(jq -r '
//  .streams[]
//  | select(.name | test("MovieBox"))
//  | select(.title | test("English"; "i"))
//  | .url
//' /tmp/plavio-matrix.json | head -n 1)
//
//curl -sS -L \
//  --range 0-0 \
//  --limit-rate 32k \
//  --max-time 20 \
//  -D /tmp/plavio-headers.txt \
//  -o /dev/null \
//  "$URL"
//
//grep -iE '^(HTTP/|content-type:|content-length:|accept-ranges:|location:)' \
//  /tmp/plavio-headers.txt