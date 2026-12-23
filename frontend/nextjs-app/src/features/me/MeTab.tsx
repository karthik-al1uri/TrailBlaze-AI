"use client";

import dynamic from "next/dynamic";
import { Button, Card, Skeleton } from "@/components/ui";
import { useAuth } from "@/lib/auth";

const FitnessPanel = dynamic(() => import("./FitnessPanel"), {
  ssr: false,
  loading: () => <Skeleton className="h-40 w-full" />,
});

export default function MeTab() {
  const auth = useAuth();
  return (
    <div className="h-full space-y-3 overflow-y-auto px-3 pb-4">
      <h2 className="px-1 pt-3 text-lg font-semibold text-text">Me</h2>

      <Card>
        <h3 className="text-base font-semibold text-text">Sign in coming soon</h3>
        <p className="mt-1 text-sm text-muted">
          Everything works without an account. Saved trails stay on this device.
        </p>
        <Button variant="secondary" onClick={auth.signIn} data-testid="me-signin" className="mt-3">
          Sign in
        </Button>
      </Card>

      <Card>
        <h3 className="mb-2 text-base font-semibold text-text">Fitness profile</h3>
        <FitnessPanel />
      </Card>

      <p className="px-1 text-sm text-muted">
        Trail data from COTREX, the US Forest Service, OpenStreetMap and the National Park Service. Map tiles
        from OpenStreetMap, OpenTopoMap, Esri, USGS and Waymarked Trails.
      </p>
    </div>
  );
}
