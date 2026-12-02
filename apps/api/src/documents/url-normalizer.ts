const removableParams = [
  "scene",
  "from",
  "isappinstalled",
  "clicktime",
  "enterid",
  "ascene",
  "sessionid",
  "subscene",
  "chksm",
  "spm",
];

export function canonicalizeUrl(input: string) {
  try {
    const url = new URL(input.trim());
    url.hash = "";
    url.hostname = url.hostname.toLowerCase();
    if (url.hostname === "mp.weixin.qq.com" && /^\/s\/[A-Za-z0-9_-]+\/?$/.test(url.pathname)) {
      url.search = "";
      url.pathname = url.pathname.replace(/\/$/, "");
      return url.toString();
    }
    for (const key of removableParams) url.searchParams.delete(key);
    for (const key of Array.from(url.searchParams.keys())) {
      if (key.toLowerCase().startsWith("utm_")) {
        url.searchParams.delete(key);
      }
    }
    url.searchParams.sort();
    return url.toString();
  } catch {
    return input.trim();
  }
}

