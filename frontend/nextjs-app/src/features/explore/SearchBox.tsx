"use client";

import { Search, X } from "lucide-react";
import { useAppStore } from "@/store/app";
import { clearSearch, submitSearch } from "./search";

export const SEARCH_PLACEHOLDER = "Search trails, towns, or 'easy dog-friendly near Boulder'";

/** The one search box. Enter (or the search button) runs it; the X goes back to the home. */
export default function SearchBox() {
  const text = useAppStore((s) => s.exploreText);
  const setText = useAppStore((s) => s.setExploreText);
  const searching = useAppStore((s) => s.searching);
  return (
    <form
      role="search"
      aria-label="Search trails"
      onSubmit={(e) => {
        e.preventDefault();
        void submitSearch(text);
      }}
      className="relative"
    >
      {/* A two-line field: the whole placeholder stays readable on a 390px phone (it wraps instead of clipping). Enter searches. */}
      <textarea
        rows={2}
        enterKeyHint="search"
        autoComplete="off"
        autoCorrect="off"
        spellCheck={false}
        placeholder={SEARCH_PLACEHOLDER}
        aria-label="Search trails"
        data-testid="explore-search"
        value={text}
        onChange={(e) => setText(e.target.value.replace(/\n/g, " "))}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            e.currentTarget.form?.requestSubmit();
          }
        }}
        className={`block h-15 w-full resize-none rounded-lg border border-border-strong bg-surface pl-4 pr-24 text-base text-text placeholder:text-muted ${text ? "py-4" : "py-1"}`}
      />
      <div className="absolute right-0 top-0 flex h-15 items-center">
        {text && (
          <button
            type="button"
            aria-label="Clear search"
            data-testid="explore-clear"
            onClick={() => clearSearch()}
            className="flex size-11 items-center justify-center text-muted hover:text-text"
          >
            <X className="size-5" aria-hidden="true" />
          </button>
        )}
        <button
          type="submit"
          aria-label="Search"
          data-testid="explore-submit"
          disabled={searching}
          className="mr-0.5 flex size-11 items-center justify-center rounded-lg bg-accent text-on-accent hover:bg-accent-hover disabled:opacity-60"
        >
          <Search className="size-5" aria-hidden="true" />
        </button>
      </div>
    </form>
  );
}
