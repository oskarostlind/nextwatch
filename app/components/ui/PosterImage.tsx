// app/components/ui/PosterImage.tsx
"use client";

// Tunn wrapper kring next/image för postrar: bilden tonar in när den laddats
// klart i stället för att poppa fram. Bara opacity animeras (GPU-komposit),
// så det kostar inget på iPhone.
//
// Blur-up: för TMDB-postrar ligger samma bild i w92 (≈3 kB, ofta redan i
// cachen) suddig under den stora, så rutan visar motivets färger direkt och
// skärps när w500 landar. Ytan är redan reserverad av anroparens
// width/height + aspect-klass, så inget hoppar.
//
// Klassen tas bort direkt på DOM-noden i onLoad i stället för via state —
// annars skulle varje laddad poster trigga en re-render av hela gridet.

import Image, { type ImageProps } from "next/image";

const TMDB_SIZE = /(image\.tmdb\.org\/t\/p\/)(w\d+|original)(\/)/;

/** w92-varianten av en TMDB-poster, annars null (egna bilder, data-URL:er …). */
function tinyTmdb(src: ImageProps["src"]): string | null {
  if (typeof src !== "string" || !TMDB_SIZE.test(src)) return null;
  const tiny = src.replace(TMDB_SIZE, "$1w92$3");
  return tiny === src ? null : tiny;
}

export default function PosterImage({ alt, className, onLoad, onError, ...rest }: ImageProps) {
  const tiny = tinyTmdb(rest.src);
  return (
    <span className="relative block overflow-hidden">
      {tiny && (
        // Vanlig <img>: next/image tillför inget för en 92 px-bild och
        // optimeringen är ändå avslagen (next.config.ts).
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={tiny}
          alt=""
          aria-hidden
          draggable={false}
          decoding="async"
          className="pointer-events-none absolute inset-0 h-full w-full scale-110 object-cover blur-md"
        />
      )}
      <Image
        {...rest}
        alt={alt}
        className={["relative", className, "opacity-0 transition-opacity duration-300"].filter(Boolean).join(" ")}
        onLoad={(e) => {
          e.currentTarget.classList.remove("opacity-0");
          onLoad?.(e);
        }}
        onError={(e) => {
          // Trasig poster-URL (TMDB tar bort bilder) ger aldrig onLoad. Utan det
          // här blev rutan permanent osynlig i stället för att visa alt-texten.
          e.currentTarget.classList.remove("opacity-0");
          onError?.(e);
        }}
      />
    </span>
  );
}
