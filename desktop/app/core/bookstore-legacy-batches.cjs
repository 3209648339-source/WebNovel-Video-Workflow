'use strict';
const {createHash}=require('node:crypto');

// Older builds could write a few bundled captures into the same tables as online reads.
// Recognize only the original millisecond and 128-bit book/value fingerprint; the same
// reading collected at any other time remains eligible. These fingerprints cannot supply data.
const fingerprints=[
  'ACtb8cESBZyIBq6lKuyFcgKACtU7wKlzech9nKrG6LEVxowV7RkcLIZ3Q6R2tYX9KiGGz2UHqlykiHP2aUP6IjGNTtEzAlwyDiirq2XaJBlBj0'+
  '0JjX8XcBPXI4qI4bOtY7zRGFy5fkEdXK+b/IVEr2S3it/4xiG8Bie6MFxi5uZvYRw9iZw3aXjU89LWWaNhdzMABLsr+Ka0/9hrYr5qqH+vSQlo'+
  'WbLelT6vd/Lja5+CqPZqZfaCKHyefrsbg7Kfg69k5I2cmTvJkCdCEdRI6oWXNwinuFgSjonKYmOfhZaGMWSYCWQ6VJxQaAamfCY8jiosdYgDX5'+
  'ak3fFO5CNPSo9LKa7KOAqfL3f8SWS96K2QeLG6znGRb8ApeoAuLHoel7Uwq4OpcsLRkJe/3taDmqB8enygMlxmDSuJTYS2apuhgZZmt0INK9tf'+
  '5pZZgtgWtDdeG4gC6ICkF1phoiZ7hMcOBey7puHEWXOVsOWDe+3NvndviVM5nF64gs5EIIV40mZ9SjVHuWHlBhdAdOL7t9+r3td9zJeNof6kUF'+
  'ibjoXiFFAtM9kJXWWV2YMvEe2g93kvVzYG/hrQ8AwE9Js3RvkeOLpFrN6+au10QPE69JP+ADbPI4BDXJqTL79bksi9',
  'ACtb8cESBZyIBq6lKuyFcgKACtU7wKlzech9nKrG6LESHcOYKuiuEcgcxAOnANN0FO+rN08z1xNGyE/KdT+16RXGjBXtGRwshndDpHa1hf0qIY'+
  'bPZQeqXKSIc/ZpQ/oiMY1O0TMCXDIOKKurZdokGTG60yKDfSbU/rW7s6R7fac0lClXGbBiC7XDwAg6sZrlN6DcTgxO+Iwt7kL81mw9CEGPTQmN'+
  'fxdwE9cjiojhs61RiyjCuudUq1zXSaVkULCXY7zRGFy5fkEdXK+b/IVEr2S3it/4xiG8Bie6MFxi5uZl0crtxhx+9+/iPAeUMdYNayFSmXPFWz'+
  '2IiESfkKngzWw7D9qD3abZ6HrbO9Wxg+FvYRw9iZw3aXjU89LWWaNhdzMABLsr+Ka0/9hrYr5qqH3+wbzo+RaGPUUyb6ZWFFd/i/FZ/5Tzy0Q9'+
  '+4TKdmlBf5bBAoQ3N5vPSpEBlUCq5n+vSQloWbLelT6vd/Lja5+CqPZqZfaCKHyefrsbg7Kfg69k5I2cmTvJkCdCEdRI6oWXNwinuFgSjonKYm'+
  'OfhZaGMWSYCWQ6VJxQaAamfCY8jiosdYgDX5ak3fFO5CNPSo9LKa7KOAqfL3f8SWS96K2QeLG6znGRb8ApeoAuLHoekLPh4tdRRigDrn692a5g'+
  '7Ze1MKuDqXLC0ZCXv97Wg5qgfHp8oDJcZg0riU2EtmqboYGWZrdCDSvbX+aWWYLYFq30ViCFwPLqw3WR8r3F9by0N14biALogKQXWmGiJnuEvi'+
  'GkRR6u5mHoYsDpuNASyb7lu+77oW0dn3Ch3Wnb+bzCpXEd76IwF0Poyf/yCnifxw4F7Lum4cRZc5Ww5YN77c2+d2+JUzmcXriCzkQghXjSZn1K'+
  'NUe5YeUGF0B04vu336ve133Ml42h/qRQWJuOheIUUC0z2QldZZXZgy8R7aDmrLEUxOn5ygN+8Kyi457y9lsaN56m/6W9VRpFreCgFPd5L1c2Bv'+
  '4a0PAMBPSbN0b5Hji6RazevmrtdEDxOvST/gA2zyOAQ1yaky+/W5LIvf6FuQGoTX6cPeDH0tRcSaw=',
  'Eh3DmCrorhHIHMQDpwDTdBTvqzdPM9cTRshPynU/tekxutMig30m1P61u7Oke32nNJQpVxmwYgu1w8AIOrGa5Teg3E4MTviMLe5C/NZsPQhRiy'+
  'jCuudUq1zXSaVkULCXZdHK7cYcfvfv4jwHlDHWDWshUplzxVs9iIhEn5Cp4M1sOw/ag92m2eh62zvVsYPhff7BvOj5FoY9RTJvplYUV3+L8Vn/'+
  'lPPLRD37hMp2aUF/lsEChDc3m89KkQGVQKrmkLPh4tdRRigDrn692a5g7a30ViCFwPLqw3WR8r3F9by+IaRFHq7mYehiwOm40BLJvuW77vuhbR'+
  '2fcKHdadv5vMKlcR3vojAXQ+jJ//IKeJ/mrLEUxOn5ygN+8Kyi457y9lsaN56m/6W9VRpFreCgFP6FuQGoTX6cPeDH0tRcSaw=',
  'AYanIHbkdYj4Xb8sy+0pbwWpaRmdm0sX1OpPlr8FgY8Ja3KfzCLGN4cn7igpPIwoDYoXfgH0QL5oVNM/dJzQew8B6wUaci6wrGHwsBahiSUQac'+
  'OcgHHnvtCGA2EmbyyzFrKXSNtaWZNwkjhB7VZafBh3UZQcsTp/076i7lVZ0rQZbUaR/SlPx7xQgIgaPGmUHIDw3IKELgg9pDwI5CjILy0ybueI'+
  'IObxip3NPMa6tHUvAok1+jAkTB5JFrFT3ZCwMuJvnRW7tU9BWy+EUQNyITMOrUTW2U81jIj6ZTGnNaQ2tUxS5njRAlxQj20L6TgqN92G7GV8tq'+
  'itMikmfopX8z3PnvriEsAS6eiLRim8D7BDwokdBPNXyB9w+nPnFA1iTd5yTkF/8DlVnejduR5fYlA2Als0/EgXOmjDoPYLX/duno36z0QRT3sb'+
  'EoM/eKcQb1algNi07l7R6rI15R72KHYk0ph5bKSA8isCK3Xbbx56emXO2SReCKCIooCwWeLFiMVFJ9J46jHwCzuZUmqbvI29TflvFSVb8xwZnI'+
  'Zf2o+OzA8OQVEzLWoCQpwZY63tmbMVlYfo6Ln5YE0vGHHLIpn1DyLNBldjUmqzg5pYR22jAbkkEvQNogO2gz6ToAKNpHZEdQYU4Xu0huqluwQI'+
  'iqgVX4xv1C05KtlD2d8ptAupLHxdYD3Mf593Jez003ZhqiCcRm5zQ+SpihR//iqSSap8S6Hfm4GxAvDhRhLZ8JOxKHWwRKuJOt1dW06RUxUetT'+
  'TSEMLIGdFG3SPNLpMlgLYIovqHsRtWROtxEnL6mpi5ZgO5f+jZyUP2Ndi+c/HVuoRVBUv0AvmzoI/YFm6fScsLq9ybA5d1aOA95R36KfHSMAG7'+
  'RBGImojtdMT9JosF1BixiDR8T24Dg/+oPJl/sN7ynkC/qGnIug7oyZzwSGPm6c9ehF+hM//72hgfPbwS5wAen6HEwWYErgnIvcPqEe3enKIoMp'+
  'er/837NdjDV9/v6Ysbw/vmCaUNC80v4XMI8qlDa0tYHcMnIJ3TPEZah/ssRmvBMijTecqvZ6b35bY=',
  'AYanIHbkdYj4Xb8sy+0pbwWpaRmdm0sX1OpPlr8FgY8Ja3KfzCLGN4cn7igpPIwoDYoXfgH0QL5oVNM/dJzQew8B6wUaci6wrGHwsBahiSUQac'+
  'OcgHHnvtCGA2EmbyyzFrKXSNtaWZNwkjhB7VZafBh3UZQcsTp/076i7lVZ0rQZbUaR/SlPx7xQgIgaPGmUHIDw3IKELgg9pDwI5CjILy0ybueI'+
  'IObxip3NPMa6tHUvAok1+jAkTB5JFrFT3ZCwMoZwKSTyo098LMEjw3jW+zLib50Vu7VPQVsvhFEDciE2tUxS5njRAlxQj20L6TgqN92G7GV8tq'+
  'itMikmfopX8z3PnvriEsAS6eiLRim8D7BN3nJOQX/wOVWd6N25Hl9iUDYCWzT8SBc6aMOg9gtf926ejfrPRBFPexsSgz94pxBu3e1JTbircKjw'+
  'j68kYtJpb1algNi07l7R6rI15R72KHYk0ph5bKSA8isCK3Xbbx56emXO2SReCKCIooCwWeLFiGuWi+AMExECLhoxs+/F54jFRSfSeOox8As7mV'+
  'Jqm7yNvU35bxUlW/McGZyGX9qPjswPDkFRMy1qAkKcGWOt7ZmzFZWH6Oi5+WBNLxhxyyKZ9Q8izQZXY1Jqs4OaWEdtowG5JBL0DaIDtoM+k6AC'+
  'jaR2RHUGFOF7tIbqpbsECIqoFV+Mb9QtOSrZQ9nfKbQLqiCcRm5zQ+SpihR//iqSSap8S6Hfm4GxAvDhRhLZ8JOxKHWwRKuJOt1dW06RUxUetT'+
  'TSEMLIGdFG3SPNLpMlgLYIovqHsRtWROtxEnL6mpi5ZgO5f+jZyUP2Ndi+c/HVuoRVBUv0AvmzoI/YFm6fScsLq9ybA5d1aOA95R36KfHSMAG7'+
  'RBGImojtdMT9JosF1BixiDR8T24Dg/+oPJl/sN7ynkC/qGnIug7oyZzwSGPm6c9ehF+hM//72hgfPbwS5wAen6HEwWYErgnIvcPqEe3enKIoMp'+
  'er/837NdjDV9/v6Ysbw/vmCaUNC80v4XMI8qlDa0tYHcMnIJ3TPEZah/ssRmvBMijTecqvZ6b35bY=',
  '8FsCrmXs+Fwt/4Zht7f8iw==',
  'Rne238koV22DWHbdzJfglg==',
  'kJ86BoPch1ZFjax/JfCrbA==',
  'Xw3jnd4lo7Z1VAHpKQTFug==',
  'VJVbjVSjS6ZWG1DQEDNxZg==',
].map(encoded=>{
  const hex=Buffer.from(encoded,'base64').toString('hex');
  return new Set(hex.match(/.{32}/g));
});

const batches={
  shuqi: new Map([
    ['2026-11-30T17:39:23.199Z', 5],
    ['2026-11-30T17:39:23.039Z', 6],
    ['2026-11-30T17:39:23.118Z', 7],
    ['2026-11-30T17:39:23.076Z', 8],
    ['2026-11-30T17:39:23.399Z', 9],
    ['2026-11-30T17:47:07.900Z', 5],
    ['2026-11-30T17:47:07.996Z', 6],
    ['2026-11-30T17:47:07.803Z', 7],
    ['2026-11-30T17:47:07.870Z', 8],
    ['2026-11-30T17:47:08.147Z', 9],
  ]),
  zongheng: new Map([
    ['2026-11-30T19:08:19.591Z', 3],
    ['2026-11-30T19:08:19.906Z', 4],
    ['2026-11-30T19:09:47.581Z', 3],
    ['2026-11-30T19:09:47.938Z', 4],
  ]),
  faloo: new Map([
    ['2026-11-30T19:09:42.733Z', 0],
    ['2026-11-30T19:09:42.936Z', 1],
    ['2026-11-30T19:09:42.931Z', 2],
    ['2026-11-30T19:10:49.702Z', 0],
    ['2026-11-30T19:10:49.705Z', 1],
    ['2026-11-30T19:10:49.441Z', 2],
  ]),
};

const snapshots=new Map([
  ['2026-11-30T19:09:42.936Z', 'faloo-weekly-reward-2026-12-01-77b7211fe96f390c359d'],
  ['2026-11-30T19:10:49.705Z', 'faloo-weekly-reward-2026-12-01-77b7211fe96f390c359d'],
  ['2026-11-30T19:08:19.591Z', 'zongheng-new-book-2026-12-01-8583413341b04fe29dc0'],
  ['2026-11-30T19:08:19.906Z', 'zongheng-new-book-2026-12-01-35bb6ef18e2efea8d3a1'],
  ['2026-11-30T19:09:47.581Z', 'zongheng-new-book-2026-12-01-8583413341b04fe29dc0'],
  ['2026-11-30T19:09:47.938Z', 'zongheng-new-book-2026-12-01-35bb6ef18e2efea8d3a1'],
]);

function isPackagedObservation(platform,bookId,at,value){
  const index=batches[platform]?.get(at);
  if(index==null || !Number.isSafeInteger(value))return false;
  const fingerprint=createHash('sha256').update(String(bookId)+'/'+value).digest('hex').slice(0,32);
  return fingerprints[index].has(fingerprint);
}

function isPackagedSnapshot(s){
  return typeof s?.id==='string' && snapshots.get(s.fetchedAt)===s.id;
}

module.exports={isPackagedObservation,isPackagedSnapshot};
