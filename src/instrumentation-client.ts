import { pageOpening, watchQuality } from "@/components/quality/report-quality"

/** Runs once per page load, before React takes the page over: faults and slow pages are noticed from the start. */
watchQuality()

export const onRouterTransitionStart = pageOpening
