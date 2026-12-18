import type { CropCategory } from "../../constants";
import { Batch, Crop } from "../../models";
import { conflict, notFound } from "../../utils/errors";
import { escapeRegex, oid } from "../../utils/helpers";
import { inTx } from "../../utils/tx";
import { toCropDto } from "../../shared/dto";

async function inUseSet(ids: unknown[]): Promise<Set<string>> {
  const rows = await Batch.aggregate([{ $match: { cropId: { $in: ids } } }, { $group: { _id: "$cropId" } }]);
  return new Set(rows.map((r) => String(r._id)));
}

export async function listCrops(f: { category?: string; active?: "true" | "false"; q?: string }) {
  const match: Record<string, unknown> = {};
  if (f.category) match.category = f.category;
  if (f.active) match.active = f.active === "true";
  if (f.q?.trim()) match.name = { $regex: escapeRegex(f.q.trim()), $options: "i" };
  const crops = await Crop.find(match).collation({ locale: "en", strength: 2 }).sort({ category: 1, name: 1 }).lean();
  const used = await inUseSet(crops.map((c) => c._id));
  return crops.map((c) => toCropDto(c, used.has(String(c._id))));
}

export async function getCrop(id: string) {
  const c = await Crop.findById(oid(id, "Crop")).lean();
  if (!c) throw notFound("Crop");
  return toCropDto(c, !!(await Batch.exists({ cropId: c._id })));
}

export async function createCrop(input: { name: string; category: CropCategory; image: string; season: string; description: string; active: boolean }) {
  try {
    const c = await Crop.create(input);
    return toCropDto(c.toObject(), false);
  } catch (e) {
    if ((e as { code?: number }).code === 11000) throw conflict("A crop with this name already exists.");
    throw e;
  }
}

export async function updateCrop(id: string, patch: Record<string, unknown>) {
  try {
    const c = await Crop.findByIdAndUpdate(oid(id, "Crop"), { $set: patch }, { returnDocument: "after", runValidators: true }).lean();
    if (!c) throw notFound("Crop");
    return toCropDto(c, !!(await Batch.exists({ cropId: c._id })));
  } catch (e) {
    if ((e as { code?: number }).code === 11000) throw conflict("A crop with this name already exists.");
    throw e;
  }
}

/** Policy: a crop referenced by any batch (any status) can only be deactivated, never deleted. */
export async function deleteCrop(id: string) {
  const _id = oid(id, "Crop");
  await inTx(async (session) => {
    const crop = await Crop.findById(_id, null, { session }).lean();
    if (!crop) throw notFound("Crop");
    if (await Batch.exists({ cropId: _id }).session(session)) {
      throw conflict("This crop is used by existing harvest batches and cannot be deleted. Deactivate it instead.");
    }
    await Crop.deleteOne({ _id }, { session });
  });
  return { deleted: true };
}
