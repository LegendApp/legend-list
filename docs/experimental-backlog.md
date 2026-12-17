# Independent viewport follow-ups

Use this list for issues that can wait until after the [adoption decision](experimental-adoption.md). Record the behavior, supporting evidence and what would make it worth revisiting.

- **Buffer refill after reversing direction.** Twenty two-row moves rendered 43 distinct items. Three were ahead of the viewport. An earlier change improved command latency but increased CPU use. Revisit if matched expensive-row scrolling shows worse coverage or latency. See the [experiment](experimental-viewport.md#deferred-follow-up-on-expensive-rows).
- **Remaining sticky slot renders.** Changes in the next header's offset can move the current header's push boundary. Revisit only if the [slot breakdown](experimental-viewport.md#what-the-app-a-slot-counter-measures) shows notifications without a changed input or a visible regression.
