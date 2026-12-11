// Netlify Function: весь бэкенд сайта.
// Список хранится в Netlify Blobs (общий для всех устройств),
// данные о фильмах берутся с Кинопоиска (kinopoiskapiunofficial.tech).
//
// Переменные окружения:
//   KINOPOISK_API_KEY — ключ API Кинопоиска
//   EDIT_PASSWORD     — ваш пароль для добавления/удаления/отметок
//
// Маршруты:
//   GET    /api/items          — список (открыт всем)
//   GET    /api/search?q=...   — варианты для добавления (нужен пароль)
//   GET    /api/check          — проверка пароля
//   POST   /api/items          — добавить {id}              (пароль)
//   PATCH  /api/items/:id      — {watched: true|false}      (пароль)
//   DELETE /api/items/:id      — удалить                    (пароль)

import { getStore } from "@netlify/blobs";
import { createHash, timingSafeEqual } from "node:crypto";

const KP = "https://kinopoiskapiunofficial.tech/api";

const TYPES = {
  FILM: "Фильм",
  TV_SERIES: "Сериал",
  MINI_SERIES: "Мини-сериал",
  TV_SHOW: "ТВ-шоу",
  VIDEO: "Видео",
};

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });

const store = () => getStore({ name: "movies", consistency: "strong" });
const readItems = async () => (await store().get("items", { type: "json" })) || [];
const writeItems = (items) => store().setJSON("items", items);

const sha = (s) => createHash("sha256").update(String(s)).digest();

async function checkAuth(req) {
  const pass = Netlify.env.get("EDIT_PASSWORD");
  if (!pass) return { error: json({ error: "На сервере не задан EDIT_PASSWORD" }, 500) };
  const given = req.headers.get("x-password") || "";
  if (!timingSafeEqual(sha(given), sha(pass))) {
    await new Promise((r) => setTimeout(r, 800)); // притормаживаем подбор пароля
    return { error: json({ error: "Неверный пароль" }, 401) };
  }
  return {};
}

async function kp(path) {
  const key = Netlify.env.get("KINOPOISK_API_KEY");
  if (!key) throw new Error("На сервере не задан KINOPOISK_API_KEY");
  const r = await fetch(KP + path, { headers: { "X-API-KEY": key } });
  if (!r.ok) throw new Error(`Кинопоиск API: ${r.status}`);
  return r.json();
}

const numRating = (v) => (v && /^\d+(\.\d+)?$/.test(String(v)) ? parseFloat(v) : null);

export default async (req) => {
  const url = new URL(req.url);
  const parts = url.pathname.replace(/^\/api\/?/, "").split("/").filter(Boolean);
  const [route, id] = parts;

  try {
    // ---------- чтение списка ----------
    if (route === "items" && req.method === "GET") {
      return json({ items: await readItems() });
    }

    // ---------- всё остальное — только с паролем ----------
    const auth = await checkAuth(req);
    if (auth.error) return auth.error;

    if (route === "check") return json({ ok: true });

    if (route === "search" && req.method === "GET") {
      const q = (url.searchParams.get("q") || "").trim();
      if (!q) return json({ results: [] });
      const s = await kp(`/v2.1/films/search-by-keyword?keyword=${encodeURIComponent(q)}&page=1`);
      const results = (s.films || []).slice(0, 8).map((f) => ({
        id: f.filmId,
        title: f.nameRu || f.nameEn || "Без названия",
        year: f.year || null,
        type: TYPES[f.type] || "Фильм",
        poster: f.posterUrlPreview || null,
        rating: numRating(f.rating),
        description: f.description || "",
      }));
      return json({ results });
    }

    if (route === "items" && req.method === "POST") {
      const body = await req.json();
      const kpId = parseInt(body.id, 10);
      if (!kpId) return json({ error: "Не указан id" }, 400);

      const items = await readItems();
      if (items.some((i) => i.id === kpId)) return json({ error: "Уже в списке" }, 409);

      const d = await kp(`/v2.2/films/${kpId}`);
      const item = {
        id: d.kinopoiskId,
        title: d.nameRu || d.nameOriginal || d.nameEn || "Без названия",
        original: d.nameOriginal && d.nameOriginal !== d.nameRu ? d.nameOriginal : null,
        year: d.year || null,
        type: TYPES[d.type] || "Фильм",
        rating: d.ratingKinopoisk ?? null,
        poster: d.posterUrlPreview || d.posterUrl || null,
        genres: (d.genres || []).map((g) => g.genre).slice(0, 3),
        description: d.shortDescription || d.description || "",
        url: d.webUrl || `https://www.kinopoisk.ru/film/${d.kinopoiskId}/`,
        watched: false,
        addedAt: Date.now(),
      };
      items.unshift(item);
      await writeItems(items);
      return json({ item }, 201);
    }

    if (route === "items" && id && req.method === "PATCH") {
      const body = await req.json();
      const items = await readItems();
      const it = items.find((i) => String(i.id) === id);
      if (!it) return json({ error: "Не найдено" }, 404);
      if (typeof body.watched === "boolean") it.watched = body.watched;
      if ("myRating" in body) {
        const r = body.myRating;
        if (r === null) it.myRating = null;
        else if (Number.isInteger(r) && r >= 1 && r <= 10) it.myRating = r;
        else return json({ error: "Оценка должна быть от 1 до 10" }, 400);
      }
      await writeItems(items);
      return json({ item: it });
    }

    if (route === "items" && id && req.method === "DELETE") {
      const items = await readItems();
      await writeItems(items.filter((i) => String(i.id) !== id));
      return json({ ok: true });
    }

    return json({ error: "Не найдено" }, 404);
  } catch (e) {
    return json({ error: String(e.message || e) }, 502);
  }
};

export const config = { path: "/api/*" };
