import { authenticateService } from "@/lib/integrations/auth";
import { apiError, checkOrigin } from "@/lib/integrations/http";
import { getFollowers } from "@/lib/integrations/metrics";

export async function GET(request: Request) {
  try {
    checkOrigin(request);
    const context = await authenticateService(request);
    const data = await getFollowers(context);
    return Response.json({ data }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return apiError(error); }
}
