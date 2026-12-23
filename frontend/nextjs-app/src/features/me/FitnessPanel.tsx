"use client";

import { Chip } from "@/components/ui";
import { useAppStore, type FitnessProfile } from "@/store/app";

const LABEL = "text-sm font-semibold text-muted";

export default function FitnessPanel() {
  const profile = useAppStore((s) => s.fitnessProfile);
  const filterOn = useAppStore((s) => s.fitnessFilterOn);
  const update = useAppStore((s) => s.updateFitness);

  return (
    <div className="space-y-4">
      <button
        type="button"
        role="switch"
        aria-checked={filterOn}
        onClick={() => update({ _filterOn: !filterOn })}
        className="flex min-h-11 w-full items-center justify-between gap-3 text-left"
      >
        <span className="text-base text-text">Filter trails to my level</span>
        <span
          aria-hidden="true"
          className={`relative h-6 w-11 shrink-0 rounded-sm transition-colors duration-200 ${filterOn ? "bg-accent" : "bg-border-strong"}`}
        >
          <span
            className={`absolute left-0.5 top-0.5 size-5 rounded-sm bg-surface transition-transform duration-200 ${filterOn ? "translate-x-5" : ""}`}
          />
        </span>
      </button>

      <div>
        <span className={LABEL}>Fitness level</span>
        <div className="mt-1 flex flex-wrap gap-2">
          {(["beginner", "intermediate", "advanced"] as const).map((level) => (
            <Chip key={level} selected={profile.fitness_level === level} onClick={() => update({ fitness_level: level })} className="capitalize">
              {level}
            </Chip>
          ))}
        </div>
      </div>

      <div>
        <label htmlFor="fit-dist" className={LABEL}>Max distance: {profile.max_distance_miles} mi</label>
        <input
          id="fit-dist"
          type="range"
          min={1}
          max={30}
          step={1}
          value={profile.max_distance_miles}
          onChange={(e) => update({ max_distance_miles: Number(e.target.value) })}
          className="mt-1 block h-11 w-full accent-accent"
        />
      </div>

      <div>
        <label htmlFor="fit-elev" className={LABEL}>
          Max elevation gain: {profile.max_elevation_gain_ft.toLocaleString()} ft
        </label>
        <input
          id="fit-elev"
          type="range"
          min={0}
          max={5000}
          step={100}
          value={profile.max_elevation_gain_ft}
          onChange={(e) => update({ max_elevation_gain_ft: Number(e.target.value) })}
          className="mt-1 block h-11 w-full accent-accent"
        />
      </div>

      <div>
        <label htmlFor="fit-surface" className={LABEL}>Surface preference</label>
        <select
          id="fit-surface"
          value={profile.preferred_surface}
          onChange={(e) => update({ preferred_surface: e.target.value as FitnessProfile["preferred_surface"] })}
          className="mt-1 h-11 w-full rounded-sm border border-border-strong bg-surface px-3 text-base text-text"
        >
          <option value="any">Any</option>
          <option value="paved">Paved</option>
          <option value="dirt">Dirt</option>
          <option value="gravel">Gravel</option>
        </select>
      </div>

      <p className="text-sm text-muted">Settings are saved on this device.</p>
    </div>
  );
}
