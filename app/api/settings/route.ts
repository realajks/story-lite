import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { saveSettings, settingsForClient } from "@/lib/services/settings";

export async function GET() {
  return NextResponse.json(settingsForClient());
}

export async function PUT(req: NextRequest) {
  const body = z.object({
    provider: z.string().optional(),
    providers: z.record(z.object({
      apiKey: z.string().optional(), baseUrl: z.string().optional(), model: z.string().optional()
    })).optional(),
    temperature: z.number().min(0).max(2).optional(),
    perFeature: z.object({
      planner: z.number().min(0).max(2).optional(),
      writer: z.number().min(0).max(2).optional(),
      reviewer: z.number().min(0).max(2).optional(),
      polisher: z.number().min(0).max(2).optional(),
      learner: z.number().min(0).max(2).optional()
    }).optional(),
    maxTokens: z.object({
      planner: z.number().min(1).max(65536).optional(),
      writer: z.number().min(1).max(65536).optional(),
      reviewer: z.number().min(1).max(65536).optional(),
      polisher: z.number().min(1).max(65536).optional(),
      learner: z.number().min(1).max(65536).optional(),
      characters: z.number().min(1).max(65536).optional(),
      summarize: z.number().min(1).max(65536).optional()
    }).optional(),
    aiWriting: z.boolean().optional(),
    workflowProvider: z.object({
      planner: z.string().optional(),
      writer: z.string().optional(),
      reviewer: z.string().optional(),
      polisher: z.string().optional(),
      learner: z.string().optional()
    }).optional(),
    workflowEnabled: z.object({
      planner: z.boolean().optional(),
      writer: z.boolean().optional(),
      reviewer: z.boolean().optional(),
      polisher: z.boolean().optional(),
      learner: z.boolean().optional()
    }).optional(),
    planAsk: z.boolean().optional(),
    thinking: z.object({
      planner: z.enum(["auto", "on", "off"]).optional(),
      writer: z.enum(["auto", "on", "off"]).optional(),
      reviewer: z.enum(["auto", "on", "off"]).optional(),
      polisher: z.enum(["auto", "on", "off"]).optional(),
      learner: z.enum(["auto", "on", "off"]).optional()
    }).optional(),
    digestEnabled: z.boolean().optional(),
    globalSkill: z.object({
      enabled: z.boolean().optional(),
      content: z.string().optional()
    }).optional()
  }).parse(await req.json());
  saveSettings(body);
  return NextResponse.json(settingsForClient());
}
