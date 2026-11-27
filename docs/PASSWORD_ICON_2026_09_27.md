# Inline password visibility control

The shared PasswordInput now positions a text-free SVG eye button inside the
trailing edge of the input. Extra input padding prevents password text from
overlapping the 44px touch target. The icon changes to a slashed eye when visible.
Accessible Show/Hide labels, aria-controls and pressed state remain; the SVG is
decorative. A native button supplies keyboard activation and cannot submit the
form. Disabled inputs also disable the control. Edge's duplicate reveal control
is hidden. Recovery uses the same shared component for consistent behavior.

Focused auth/recovery harness: 9 passed, including masking, both toggle directions,
value/autocomplete preservation, icon-only presentation, disabled control and
shared sign-in/register integration. Lint and whitespace checks passed. Actual
browser/mobile layout and assistive technology checks remain outstanding.
