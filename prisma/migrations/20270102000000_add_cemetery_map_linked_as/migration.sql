-- 職員が地図の場所を決めた時の区名と番号。あとで番号が変わったことを見つけるために残す
ALTER TABLE "cemetery_map_frame_plots" ADD COLUMN IF NOT EXISTS "linked_as" VARCHAR(200);
