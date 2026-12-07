import express from 'express';

const app = express();
app.use(express.json());

const KEY = process.env.ALFA_API_KEY || '';
const ALFA_HEADERS: Record<string, string> = {
  'Api-Key': KEY,
  'x-api-key': KEY,
  'App-Name': 'CEXP-CLOUD',
  Platform: 'ANDROID',
  'User-Agent':
    'Mozilla/5.0 (Linux; Android 11; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/114.0.0.0 Mobile Safari/537.36',
};

const mutasiCache = new Map<string, any>();

function cleanText(html: string): string {
  return html.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
}

async function fetchMutasiData(storeId: string, dateSo: string, plu: string, stockFisik = 0) {
  const cacheKey = `${storeId.trim().toUpperCase()}_${dateSo}_${plu.trim()}`;
  if (mutasiCache.has(cacheKey)) return mutasiCache.get(cacheKey);
  const url = `https://app.alfastore.co.id/prd/api/rpt/laporan/laporan_posisi_mutasi_per_plu?storeId=${encodeURIComponent(
    storeId.trim().toUpperCase()
  )}&periode1=${encodeURIComponent(dateSo)}&periode2=${encodeURIComponent(dateSo)}&plu=${encodeURIComponent(plu.trim())}`;
  try {
    const res = await fetch(url, { headers: ALFA_HEADERS });
    if (!res.ok) return { plu, stockOh: stockFisik, plusMinus: 0, found: false, error: `HTTP ${res.status}` };
    const html = await res.text();
    const tbodyMatch = html.match(/<table class="datatable"[^>]*>[\s\S]*?<tbody>([\s\S]*?)<\/tbody>/i);
    const miss = { plu, stockOh: stockFisik, plusMinus: 0, found: false };
    if (!tbodyMatch) {
      mutasiCache.set(cacheKey, miss);
      return miss;
    }
    const trMatches = [...tbodyMatch[1].matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)];
    for (const tr of trMatches) {
      const tds = [...tr[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map((m) => cleanText(m[1]));
      if (tds.length >= 10 && tds[1] === plu.trim()) {
        const n = (i: number) => parseFloat(tds[i].replace(/,/g, '')) || 0;
        const saldoAwal = n(3), receipt = n(4), returnQty = n(5), sales = n(6), koreksi = n(7), saldo = n(8), selisi = n(9);
        const stockOh = koreksi !== 0 ? saldo - koreksi : saldo;
        const result = {
          plu, tgl: tds[0], namaProduct: tds[2], saldoAwal, receipt, return: returnQty,
          sales, koreksi, saldo, selisi, stockOh, plusMinus: stockFisik - stockOh, found: true,
        };
        mutasiCache.set(cacheKey, result);
        return result;
      }
    }
    mutasiCache.set(cacheKey, miss);
    return miss;
  } catch (err: any) {
    return { plu, stockOh: stockFisik, plusMinus: 0, found: false, error: err.message };
  }
}

async function runConcurrent<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let currentIndex = 0;
  async function worker() {
    while (currentIndex < items.length) {
      const idx = currentIndex++;
      results[idx] = await fn(items[idx]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => worker()));
  return results;
}

app.get('/api/prosentase-so', async (req, res) => {
  try {
    const storeId = ((req.query.storeId as string) || '').trim().toUpperCase();
    const dateSo = ((req.query.dateSo as string) || '').trim();
    if (!storeId || !dateSo) return res.status(400).json({ error: 'storeId dan dateSo wajib diisi' });

    const url = `https://app.alfastore.co.id/prd/api/rpt/laporan_so/prosentase_so?storeId=${encodeURIComponent(
      storeId
    )}&dateSo=${encodeURIComponent(dateSo)}`;
    const response = await fetch(url, { headers: ALFA_HEADERS });
    if (!response.ok) {
      return res.status(response.status).json({
        error: `Gagal mengambil data dari server Alfamart (Status ${response.status})`,
      });
    }
    const html = await response.text();

    const mReport = html.match(/Report<\/td>\s*<td[^>]*>:<\/td>\s*<td[^>]*>(.*?)<\/td>/i);
    const mToko = html.match(/Toko<\/td>\s*<td[^>]*>:<\/td>\s*<td[^>]*>(.*?)<\/td>/i);
    const mTokoSub = html.match(
      /<\/tr>\s*<tr>\s*<td>(?:&nbsp;|\s*)<\/td>\s*<td[^>]*>(?:&nbsp;|\s*)<\/td>\s*<td[^>]*>(.*?)<\/td>/i
    );
    const mTanggalSo = html.match(/Tanggal SO<\/td>\s*<td[^>]*>:<\/td>\s*<td[^>]*>(.*?)<\/td>/i);
    const mTanggalCetak = html.match(/Tanggal Cetak<\/td>\s*<td[^>]*>:<\/td>\s*<td[^>]*>(.*?)<\/td>/i);
    const mJenisSo = html.match(/Jenis SO<\/td>\s*<td[^>]*>:<\/td>\s*<td[^>]*>(.*?)<\/td>/i);
    const mTotalSo = html.match(/Total Item SO<\/td>\s*<td[^>]*>[:\s]*<\/td>\s*<td[^>]*>(.*?)<\/td>/i);
    const mTotalSelisih = html.match(/Total Item Selisih<\/td>\s*<td[^>]*>[:\s]*<\/td>\s*<td[^>]*>(.*?)<\/td>/i);
    const mPersen = html.match(/Persentasi Ketidaksesuaian SO<\/td>\s*<td[^>]*>[:\s]*<\/td>\s*<td[^>]*>(.*?)<\/td>/i);

    const items: any[] = [];
    let grandTotalSelisihRupiah = 0;
    const tbodyMatch = html.match(/<table class="datatable"[^>]*>[\s\S]*?<tbody>([\s\S]*?)<\/tbody>/i);
    if (tbodyMatch) {
      const trMatches = [...tbodyMatch[1].matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)];
      for (const trMatch of trMatches) {
        const trContent = trMatch[1];
        if (trContent.includes('TOTAL') || trContent.includes('border-top: 1px solid black')) {
          const totalMatch = trContent.match(/<td[^>]*class="numeric_text"[^>]*>(.*?)<\/td>/gi);
          if (totalMatch && totalMatch.length >= 2) {
            grandTotalSelisihRupiah = parseFloat(cleanText(totalMatch[totalMatch.length - 1]).replace(/,/g, '')) || 0;
          }
          continue;
        }
        const tds = [...trContent.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map((m) => cleanText(m[1]));
        if (tds.length >= 8) {
          const selisihRupiah = parseFloat(tds[7].replace(/,/g, '')) || 0;
          const stockFisik = parseFloat(tds[6].replace(/,/g, '')) || 0;
          items.push({
            no: items.length + 1, originalIndex: items.length, plu: tds[0], namaBarang: tds[1],
            conv1: tds[2], conv2: tds[3], subdept: tds[4], rack: tds[5], stockFisik,
            stockOhToko: stockFisik, plusMinus: 0, selisihRupiah, selisihRupiahRaw: tds[7], hasMutasi: false,
          });
        }
      }
    }

    const itemsWithSelisih = items.filter((it) => it.selisihRupiah !== 0);
    if (itemsWithSelisih.length > 0) {
      await runConcurrent(itemsWithSelisih, 8, async (item) => {
        const mutasi = await fetchMutasiData(storeId, dateSo, item.plu, item.stockFisik);
        if (mutasi && mutasi.found) {
          item.stockOhToko = mutasi.stockOh;
          item.plusMinus = mutasi.plusMinus;
          item.hasMutasi = true;
          item.mutasiDetail = mutasi;
        }
      });
    }

    const totalItemSo = mTotalSo ? parseInt(cleanText(mTotalSo[1]), 10) || items.length : items.length;
    const totalItemSelisih = mTotalSelisih
      ? parseInt(cleanText(mTotalSelisih[1]), 10) || itemsWithSelisih.length
      : itemsWithSelisih.length;
    const persentaseKetidaksesuaian = mPersen
      ? cleanText(mPersen[1])
      : totalItemSo > 0
      ? `${((totalItemSelisih / totalItemSo) * 100).toFixed(2)} %`
      : '0.00 %';

    res.json({
      report: mReport ? cleanText(mReport[1]) : 'PROSENTASE STOCK OPNAME',
      storeId,
      storeName: mToko ? cleanText(mToko[1]) : '',
      storeSubname: mTokoSub ? cleanText(mTokoSub[1]) : '',
      tanggalSo: mTanggalSo ? cleanText(mTanggalSo[1]) : dateSo,
      tanggalCetak: mTanggalCetak ? cleanText(mTanggalCetak[1]) : '',
      jenisSo: mJenisSo ? cleanText(mJenisSo[1]) : 'SO REGULAR TOKO',
      totalItemSo,
      totalItemSelisih,
      persentaseKetidaksesuaian,
      grandTotalSelisihRupiah,
      items,
      rawHtmlPreview: html.slice(0, 1000),
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Terjadi kesalahan pada server' });
  }
});

app.get('/api/mutasi-plu', async (req, res) => {
  try {
    const storeId = ((req.query.storeId as string) || '').trim().toUpperCase();
    const dateSo = ((req.query.dateSo as string) || '').trim();
    const plu = ((req.query.plu as string) || '').trim();
    const stockFisik = parseFloat((req.query.stockFisik as string) || '0') || 0;
    if (!storeId || !dateSo || !plu) return res.status(400).json({ error: 'storeId, dateSo, dan plu wajib diisi' });
    res.json(await fetchMutasiData(storeId, dateSo, plu, stockFisik));
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Terjadi kesalahan' });
  }
});

app.post('/api/batch-mutasi', async (req, res) => {
  try {
    const { storeId, dateSo, items } = req.body as {
      storeId: string;
      dateSo: string;
      items: { plu: string; stockFisik: number }[];
    };
    if (!storeId || !dateSo || !Array.isArray(items)) return res.status(400).json({ error: 'Format data tidak valid' });
    const results = await runConcurrent(items, 10, async (item) => ({
      plu: item.plu,
      ...(await fetchMutasiData(storeId, dateSo, item.plu, item.stockFisik)),
    }));
    const resultMap: Record<string, any> = {};
    for (const r of results) resultMap[r.plu] = r;
    res.json(resultMap);
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Terjadi kesalahan batch' });
  }
});

app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok', time: new Date().toISOString() });
});

export default app;
