# Research source and license notices

The Research Hub, public HTTPS transport and response adapters in this application are independently authored. They use Node.js built-ins and read publicly available web/JSON/RSS responses. No browser sessions, source account credentials, private social API keys or source-platform authorization are bundled.

The following primary open source references were inspected on 2026-10-30:

- **DailyHotApi**, by imsyy: <https://github.com/imsyy/DailyHotApi>. License: MIT, Copyright (c) 2023 imsyy. Primary license: <https://github.com/imsyy/DailyHotApi/blob/master/LICENSE>. Public route implementations helped verify endpoint locations and public response field meanings. No whole route, cookie acquisition, signing logic, dependencies or server implementation is copied into this application. The optional `api-hot.imsyy.top` mirror sources are explicitly identified as third-party public services; availability and freshness are not guaranteed. This reference does not license source-platform content or promise a service SLA.
- **TrendRadar**, by sansan0: <https://github.com/sansan0/TrendRadar>. License: GNU General Public License v3.0, primary license: <https://github.com/sansan0/TrendRadar/blob/master/LICENSE>. Its public project description was considered when designing local keyword monitoring and source-preserving snapshots. No TrendRadar code, dependency, data export or model prompt is included or linked into this application. Any future code reuse requires a separate license assessment.
- **UApiPro public hotboard service**: <https://uapis.cn/docs/api-reference/get-misc-hotboard>. This application uses an independently authored client for the base anonymous `GET /api/v1/misc/hotboard?type=...` endpoint, with no API key or account. Explicit third-party backup sources are limited to verified `weibo`, `douyin`, `zhihu`, `toutiao`, plus `xiaohongshu` as a clearly dated historical/backup source. No service implementation or open source license is presumed from public API access. The response's `update_time` is the aggregator's timestamp, not an independently verified platform timestamp. Public requests on 2026-10-30 returned 50/50/30/50/20 entries respectively; the Xiaohongshu data was approximately 78.7 hours old and must not be presented as current. Aggregator data older than 60 minutes is explicitly stale even when just downloaded. Signed image/cover URLs are not retained by this adapter. No historical search/time-machine/Pro parameters are sent. Anonymous access, cost and availability may change; permanent free service is not promised. Fair-use documentation: <https://uapis.cn/en/docs/getting-started/fair-use-and-rate-limiting>. The client retains the normal cache and error backoff; it does not immediately retry rate limits or acquire an account.

The local 喵币 writing workspace was read only to identify categories, declared access limits and source names. Its account data, source cookies, keys, private endpoints, authored works and granted platform authorizations are not imported. No closed-source mentor software was decompiled.

Platform names, returned titles, excerpts and metrics belong to their respective sources. Search heat, reading counts, sales, ad-spend metrics and content quality are different measurements. This application preserves original metric labels/values and does not manufacture a combined platform ranking. A public HTTP response is evidence of the response that was collected, not proof of its truth, completeness, permission for republication or commercial performance.

## MIT reference notice

Copyright (c) 2023 imsyy

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
