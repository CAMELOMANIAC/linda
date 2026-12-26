import { NextResponse } from "next/server";
import { getSession, toPublicSession } from "@/lib/session";

export async function GET() {
  const session = await getSession();
  return NextResponse.json(toPublicSession(session));
}
