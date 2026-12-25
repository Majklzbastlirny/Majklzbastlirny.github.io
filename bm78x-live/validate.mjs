#!/usr/bin/env node
/* The gate for BM78x Live. Run it in this folder after every change; it takes about half a minute:

     node validate.mjs

   It has to end with "fail 0" (exit code 0). It tests index.html itself, there is no second copy of any code:
     tests/protocol.test.mjs   the packet decoder, against real frames and Brymen's documented examples
     tests/page.test.mjs       the page in headless Chrome with a pretend meter, on servers that behave like
                               Cloudflare Pages and GitHub Pages, and opened as a file
   Needs Node 22 or newer and Google Chrome (or CHROME_PATH), but no packages and no meter. */
import './tests/protocol.test.mjs';
import './tests/page.test.mjs';
