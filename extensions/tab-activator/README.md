# Tab activator

Links on the local pages of my focus app often point to something that is already open. This extension brings that tab to the front instead of opening it again.

It does two more things for the focus app. It tells the app which tabs are open, only addresses and titles and only on this computer. When I have been off track for a long time, the app can ask it to close the one tab that matches the page I drifted to.

The code is in [service-worker.js](service-worker.js), tests are in [test-service-worker.mjs](test-service-worker.mjs).
