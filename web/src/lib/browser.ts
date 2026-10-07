import type { ClientInfo } from '@voxgrid/shared';

export function detectBrowser(): ClientInfo {
  const ua = navigator.userAgent;
  const browser = /Edg\//.test(ua)
    ? 'Edge'
    : /OPR\//.test(ua)
      ? 'Opera'
      : /Chrome\//.test(ua)
        ? 'Chrome'
        : /Firefox\//.test(ua)
          ? 'Firefox'
          : /Safari\//.test(ua)
            ? 'Safari'
            : 'Unknown';
  const version = ua.match(/(?:Edg|OPR|Chrome|Firefox|Version)\/(\d+)/)?.[1] ?? '';
  const nav = navigator as Navigator & { userAgentData?: { platform?: string } };
  const platform =
    nav.userAgentData?.platform ||
    (/Windows/.test(ua)
      ? 'Windows'
      : /Mac/.test(ua)
        ? 'macOS'
        : /Android/.test(ua)
          ? 'Android'
          : /iPhone|iPad/.test(ua)
            ? 'iOS'
            : /Linux/.test(ua)
              ? 'Linux'
              : 'Unknown');
  return {
    userAgent: ua.slice(0, 400),
    browser: `${browser} ${version}`.trim().slice(0, 60),
    platform: platform.slice(0, 60),
  };
}

export const isChromium = (): boolean => /Chrome\//.test(navigator.userAgent);
