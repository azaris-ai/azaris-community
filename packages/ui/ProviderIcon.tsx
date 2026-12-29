"use client";

import { useState, type ImgHTMLAttributes, type ReactNode } from "react";

// Provider logo image shared by the Community app and the hosted product.
// Holds no product data, catalog, or asset URLs: callers own URL resolution,
// networking policy (`referrerPolicy`, `loading`), accessible text (`alt`),
// styling, and any `fallback` rendered when an image is missing or fails.

export type ProviderIconProps = Omit<
  ImgHTMLAttributes<HTMLImageElement>,
  "src" | "alt"
> & {
  /** Resolved image URL (local asset, bundled SVG, or remote CDN). When empty
   * or after a load error, `fallback` is rendered if provided. */
  src?: string;
  /** Accessible text for the image: `""` when decorative, or the provider name
   * when the image carries meaning. */
  alt: string;
  /** Optional provider slug exposed as `data-provider` for caller styling hooks
   * (e.g. dark-mode monochrome inversion). */
  provider?: string;
  /** Rendered instead of the `<img>` when `src` is missing or fails to load.
   * When omitted, an `<img>` with a `src` stays mounted on error. */
  fallback?: ReactNode;
};

export function ProviderIcon({
  src,
  alt,
  provider,
  fallback,
  onError,
  ...imgProps
}: ProviderIconProps) {
  const [failedSrc, setFailedSrc] = useState<string>();

  if (!src || (fallback !== undefined && failedSrc === src)) {
    return fallback === undefined || fallback === null ? null : <>{fallback}</>;
  }

  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      {...imgProps}
      src={src}
      alt={alt}
      data-provider={provider}
      onError={
        fallback !== undefined || onError
          ? (event) => {
              if (fallback !== undefined) setFailedSrc(src);
              onError?.(event);
            }
          : undefined
      }
    />
  );
}
