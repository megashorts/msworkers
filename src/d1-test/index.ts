export interface Env {
  DB: D1Database;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;

    // 기본 경로 - 테이블 목록 표시
    if (path === "/" || path === "/tables") {
      const tables = await env.DB.prepare(
        "SELECT name FROM sqlite_master WHERE type='table'"
      ).all();
      return new Response(JSON.stringify(tables, null, 2), {
        headers: { "Content-Type": "application/json" }
      });
    }

    // 로그 추가 테스트
    if (path === "/add-log" && request.method === "POST") {
      try {
        const data = await request.json() as { user_id: string; action: string; details?: string };
        
        const result = await env.DB.prepare(
          "INSERT INTO logs (user_id, timestamp, action, details) VALUES (?, ?, ?, ?)"
        )
        .bind(data.user_id, new Date().toISOString(), data.action, data.details || null)
        .run();

        return new Response(JSON.stringify({ success: true, result }), {
          headers: { "Content-Type": "application/json" }
        });
      } catch (error) {
        return new Response(JSON.stringify({ success: false, error: (error as Error).message }), {
          status: 500,
          headers: { "Content-Type": "application/json" }
        });
      }
    }

    // 포인트 추가 테스트
    if (path === "/add-points" && request.method === "POST") {
      try {
        const data = await request.json() as { user_id: string; points: number; reason: string };
        
        const result = await env.DB.prepare(
          "INSERT INTO points (user_id, points, reason, timestamp) VALUES (?, ?, ?, ?)"
        )
        .bind(data.user_id, data.points, data.reason, new Date().toISOString())
        .run();

        return new Response(JSON.stringify({ success: true, result }), {
          headers: { "Content-Type": "application/json" }
        });
      } catch (error) {
        return new Response(JSON.stringify({ success: false, error: (error as Error).message }), {
          status: 500,
          headers: { "Content-Type": "application/json" }
        });
      }
    }

    // 로그 조회 테스트
    if (path === "/logs") {
      const userId = url.searchParams.get("user_id");
      let query = "SELECT * FROM logs";
      let params: any[] = [];
      
      if (userId) {
        query += " WHERE user_id = ?";
        params.push(userId);
      }
      
      query += " ORDER BY timestamp DESC LIMIT 10";
      
      const logs = await env.DB.prepare(query)
        .bind(...params)
        .all();
      
      return new Response(JSON.stringify(logs, null, 2), {
        headers: { "Content-Type": "application/json" }
      });
    }

    // 포인트 조회 테스트
    if (path === "/points") {
      const userId = url.searchParams.get("user_id");
      
      if (!userId) {
        return new Response(JSON.stringify({ error: "user_id is required" }), {
          status: 400,
          headers: { "Content-Type": "application/json" }
        });
      }
      
      const points = await env.DB.prepare(
        "SELECT * FROM points WHERE user_id = ? ORDER BY timestamp DESC LIMIT 10"
      )
      .bind(userId)
      .all();
      
      return new Response(JSON.stringify(points, null, 2), {
        headers: { "Content-Type": "application/json" }
      });
    }

    // 기본 응답
    return new Response("D1 테스트 API", {
      headers: { "Content-Type": "text/plain" }
    });
  }
};
