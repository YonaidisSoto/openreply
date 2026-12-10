import { authenticateService } from "@/lib/integrations/auth";
import { apiError, checkOrigin } from "@/lib/integrations/http";
import { getPostMetrics, parseMetricsLimit } from "@/lib/integrations/metrics";

// Paginated media plus up to two insight requests per post.
export const maxDuration = 60;

export async function GET(request: Request) {
  try {
    checkOrigin(request);
    const context = await authenticateService(request);
    const limit = parseMetricsLimit(new URL(request.url).searchParams.get("limit"));
    const data = await getPostMetrics(context, limit);
    return Response.json({ data }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return apiError(error); }
}
