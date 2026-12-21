// lib/nativeUserAgent.ts
//
// Serverns gissning: kan den här requesten komma från vår egen iOS-/Android-app?
// Import-fri med flit (samma skäl som lib/seo.ts).
//
// Används av startsidan för att avgöra om AuthGate ska hålla kvar laddningsvyn
// redan i serverns HTML (apparna) eller visa landningen direkt (webben). Vid
// tvekan svarar den true — då gäller det gamla, försiktiga beteendet.

/** In-app-webbläsare som saknar "Safari/" precis som vår app, men är webb. */
const OTHER_IN_APP = /Instagram|FBAN|FBAV|FB_IAB|Snapchat|musical_ly|BytedanceWebview|LinkedInApp|Pinterest/;

export function mayBeNativeApp(userAgent: string): boolean {
  // Android-appen taggar sig själv (capacitor.config.ts → appendUserAgent).
  if (userAgent.includes("NextWatchAndroid")) return true;
  if (OTHER_IN_APP.test(userAgent)) return false;
  // Android WebView utan tagg.
  if (/; wv\)/.test(userAgent)) return true;
  // iOS-appen har ingen egen tagg, men WKWebView skickar aldrig "Safari/" —
  // det gör alla riktiga webbläsare (Safari, Chrome, Firefox på iOS, Edge).
  // Gäller även iPad, som annars utger sig för att vara en Mac.
  return /AppleWebKit\//.test(userAgent) && !/Safari\//.test(userAgent);
}
