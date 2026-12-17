// Report nameplates in site/brand/nameplates/.
import daily from "@aihot/site/brand/nameplates/daily.svg?url&no-inline";
import weekly from "@aihot/site/brand/nameplates/weekly.svg?url&no-inline";
import archive from "@aihot/site/brand/nameplates/archive.svg?url&no-inline";
import viewBoxes from "@aihot/site/brand/nameplates/index.json";

const NAMEPLATES = {
  daily: { url: daily, viewBox: viewBoxes.daily },
  weekly: { url: weekly, viewBox: viewBoxes.weekly },
  archive: { url: archive, viewBox: viewBoxes.archive },
} as const;

export function Nameplate({ which, className = "" }: { which: keyof typeof NAMEPLATES; className?: string }) {
  const plate = NAMEPLATES[which];
  return (
    <svg viewBox={plate.viewBox} className={className} aria-hidden="true" focusable="false">
      <use href={`${plate.url}#accent`} className="fill-accent" />
      <use href={`${plate.url}#ink`} className="fill-ink" />
    </svg>
  );
}
