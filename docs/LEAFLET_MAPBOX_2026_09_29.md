# Approved Leaflet / Mapbox renderer replacement

Leaflet now renders the venue picker using Mapbox Streets v12 raster tiles.
The existing VITE_MAPBOX_ACCESS_TOKEN public build-time setting is unchanged.
Rebuild the frontend after changing it; use an appropriately URL-restricted public
token, never a secret token. Raster tile requests use Mapbox Static Tiles billing.
512-pixel tiles with zoomOffset -1 reduce requests compared with 256-pixel tiles.

Click-to-select, draggable venue pin, coordinate fields and the radius circle in
meters are retained. Missing tokens and tile failures leave manual coordinates
available. Map and resize listeners are cleaned up on unmount. This renderer does
not change GPS accuracy, attendance rules, device permission or verification.

## Local evidence

- Production build and frontend lint passed.
- Map JavaScript chunk: 150.21 KB, gzip 44.05 KB (previously about 1.84 MB).
- All frontend script tests: 67 passed, no failures or skips. Existing bundle
  threshold unchanged.
- Three new mocked-component tests cover tiles/configuration, coordinate order,
  click/drag callbacks, radius updates, clearing coordinates, missing token,
  tile failure and listener cleanup. These are not real-provider browser tests.

## Remaining acceptance

With a restricted staging token, verify desktop and mobile map loading, attribution,
pin dragging, zoom controls, radius updates, saving/reopening venue coordinates,
and manual entry with tiles blocked. Confirm provider usage/billing and static-host
security policies. No live provider calls or production settings changed for these
tests. No commit, push, merge or deployment has been performed.
