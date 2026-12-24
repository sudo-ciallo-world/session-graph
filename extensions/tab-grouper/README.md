# Tab grouper

Waits ten seconds after a new tab opens, asks a local model which task it belongs to and puts it into that tab group. Groups are sorted by the priority of their task. When I move a tab by hand, the correction is used as an example next time.

The rules are in [order-core.js](order-core.js), the browser part is in [background.js](background.js).
