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
      material: z.number().min(0).max(2).optional(),
      planner: z.number().min(0).max(2).optional(),
      chapterOutline: z.number().min(0).max(2).optional(),
      writer: z.number().min(0).max(2).optional(),
      modify: z.number().min(0).max(2).optional(),
      polisher: z.number().min(0).max(2).optional(),
      deai: z.number().min(0).max(2).optional(),
      deaiRevise: z.number().min(0).max(2).optional(),
      storyReview: z.number().min(0).max(2).optional(),
      assistant: z.number().min(0).max(2).optional()
    }).optional(),
    maxTokens: z.object({
      material: z.number().min(1).max(65536).optional(),
      planner: z.number().min(1).max(65536).optional(),
      chapterOutline: z.number().min(1).max(65536).optional(),
      writer: z.number().min(1).max(65536).optional(),
      modify: z.number().min(1).max(65536).optional(),
      polisher: z.number().min(1).max(65536).optional(),
      deai: z.number().min(1).max(65536).optional(),
      deaiRevise: z.number().min(1).max(65536).optional(),
      storyReview: z.number().min(1).max(65536).optional(),
      assistant: z.number().min(1).max(65536).optional(),
      characters: z.number().min(1).max(65536).optional(),
      summarize: z.number().min(1).max(65536).optional()
    }).optional(),
    aiWriting: z.boolean().optional(),
    workflowProvider: z.object({
      material: z.string().optional(),
      planner: z.string().optional(),
      chapterOutline: z.string().optional(),
      writer: z.string().optional(),
      modify: z.string().optional(),
      polisher: z.string().optional(),
      deai: z.string().optional(),
      deaiRevise: z.string().optional(),
      storyReview: z.string().optional(),
      assistant: z.string().optional()
    }).optional(),
    workflowModel: z.object({
      material: z.string().optional(),
      planner: z.string().optional(),
      chapterOutline: z.string().optional(),
      writer: z.string().optional(),
      modify: z.string().optional(),
      polisher: z.string().optional(),
      deai: z.string().optional(),
      deaiRevise: z.string().optional(),
      storyReview: z.string().optional(),
      assistant: z.string().optional()
    }).optional(),
    workflowEnabled: z.object({
      material: z.boolean().optional(),
      planner: z.boolean().optional(),
      chapterOutline: z.boolean().optional(),
      writer: z.boolean().optional(),
      modify: z.boolean().optional(),
      polisher: z.boolean().optional(),
      deai: z.boolean().optional(),
      deaiRevise: z.boolean().optional(),
      storyReview: z.boolean().optional(),
      assistant: z.boolean().optional()
    }).optional(),
    planAsk: z.boolean().optional(),
    thinking: z.object({
      material: z.enum(["auto", "on", "off"]).optional(),
      planner: z.enum(["auto", "on", "off"]).optional(),
      chapterOutline: z.enum(["auto", "on", "off"]).optional(),
      writer: z.enum(["auto", "on", "off"]).optional(),
      modify: z.enum(["auto", "on", "off"]).optional(),
      polisher: z.enum(["auto", "on", "off"]).optional(),
      deai: z.enum(["auto", "on", "off"]).optional(),
      deaiRevise: z.enum(["auto", "on", "off"]).optional(),
      storyReview: z.enum(["auto", "on", "off"]).optional(),
      assistant: z.enum(["auto", "on", "off"]).optional()
    }).optional(),
    digestEnabled: z.boolean().optional(),
    digestCreateCharacters: z.boolean().optional(),
    autoStoryReview: z.boolean().optional(),
    globalSkill: z.object({
      enabled: z.boolean().optional(),
      content: z.string().optional()
    }).optional()
  }).parse(await req.json());
  saveSettings(body);
  return NextResponse.json(settingsForClient());
}
