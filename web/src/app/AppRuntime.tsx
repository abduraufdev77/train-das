/** The phone app's background work: the trip service's events, and opening a finished trip's report. */
import { useEffect } from "react";
import { useNavigate } from "react-router-dom";
import { initLive, useLive } from "./live";

export default function AppRuntime() {
  const nav = useNavigate();
  const done = useLive((s) => s.finishedTrip);
  useEffect(initLive, []);
  useEffect(() => {
    if (!done) return;
    useLive.setState({ finishedTrip: null });
    nav(`/hisobot/live/${encodeURIComponent(done)}`);
  }, [done, nav]);
  return null;
}
