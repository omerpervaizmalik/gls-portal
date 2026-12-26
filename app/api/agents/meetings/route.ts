import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth/next";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";

export async function GET() {
  const session = (await getServerSession(authOptions as any)) as any;
  if (!session || session.user?.role !== "ADMIN") {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const meetings = await prisma.meeting.findMany({
      orderBy: { scheduledAt: "asc" },
      take: 100,
    });
    return NextResponse.json({ meetings });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || "Failed to load meetings" }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  const session = (await getServerSession(authOptions as any)) as any;
  if (!session || session.user?.role !== "ADMIN") {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const body = await req.json();
    const { title, description, location, meetingUrl, scheduledAt, durationMin, clientName, notes } = body;
    if (!title || !scheduledAt) {
      return NextResponse.json({ error: "title and scheduledAt are required" }, { status: 400 });
    }

    const meeting = await prisma.meeting.create({
      data: {
        title: String(title).trim(),
        description: description || null,
        location: location || null,
        meetingUrl: meetingUrl || null,
        scheduledAt: new Date(scheduledAt),
        durationMin: Number(durationMin) || 30,
        clientName: clientName || null,
        notes: notes || null,
        createdById: session.user.id,
        status: "SCHEDULED",
      },
    });
    return NextResponse.json({ success: true, meeting }, { status: 201 });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || "Failed to create meeting" }, { status: 500 });
  }
}

export async function PATCH(req: NextRequest) {
  const session = (await getServerSession(authOptions as any)) as any;
  if (!session || session.user?.role !== "ADMIN") {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const body = await req.json();
    const { id, status, notes } = body;
    if (!id) return NextResponse.json({ error: "id is required" }, { status: 400 });

    const data: any = {};
    if (status) data.status = status;
    if (notes !== undefined) data.notes = notes;

    const meeting = await prisma.meeting.update({ where: { id }, data });
    return NextResponse.json({ success: true, meeting });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || "Failed to update meeting" }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest) {
  const session = (await getServerSession(authOptions as any)) as any;
  if (!session || session.user?.role !== "ADMIN") {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const { searchParams } = new URL(req.url);
    const id = searchParams.get("id");
    if (!id) return NextResponse.json({ error: "id is required" }, { status: 400 });
    await prisma.meeting.delete({ where: { id } });
    return NextResponse.json({ success: true });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || "Failed to delete meeting" }, { status: 500 });
  }
}
