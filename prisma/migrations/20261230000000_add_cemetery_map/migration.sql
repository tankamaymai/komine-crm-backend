-- 霊園の地図: 土台・枠・枠と物理区画の結びつき（形のデータは取り込みの命令で入れる）
CREATE TABLE IF NOT EXISTS "cemetery_maps" (
  "id" TEXT NOT NULL,
  "name" VARCHAR(100) NOT NULL,
  "width" DOUBLE PRECISION NOT NULL,
  "height" DOUBLE PRECISION NOT NULL,
  "base" JSONB NOT NULL,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "cemetery_maps_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "cemetery_map_frames" (
  "id" TEXT NOT NULL,
  "map_id" TEXT NOT NULL,
  "source_key" VARCHAR(100),
  "kind" VARCHAR(20) NOT NULL,
  "section_key" VARCHAR(50) NOT NULL,
  "label" VARCHAR(200),
  "corners" JSONB NOT NULL,
  "plot_map_id" VARCHAR(50),
  "unsellable" BOOLEAN NOT NULL DEFAULT false,
  "parent_id" TEXT,
  "edited_by" INTEGER,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "deleted_at" TIMESTAMP(3),
  CONSTRAINT "cemetery_map_frames_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "cemetery_map_frames_map_id_fkey" FOREIGN KEY ("map_id")
    REFERENCES "cemetery_maps"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "cemetery_map_frames_parent_id_fkey" FOREIGN KEY ("parent_id")
    REFERENCES "cemetery_map_frames"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "cemetery_map_frames_source_key_key"
  ON "cemetery_map_frames"("source_key");
CREATE INDEX IF NOT EXISTS "cemetery_map_frames_map_id_idx" ON "cemetery_map_frames"("map_id");
CREATE INDEX IF NOT EXISTS "cemetery_map_frames_parent_id_idx" ON "cemetery_map_frames"("parent_id");

CREATE TABLE IF NOT EXISTS "cemetery_map_frame_plots" (
  "frame_id" TEXT NOT NULL,
  "physical_plot_id" TEXT NOT NULL,
  "source" VARCHAR(10) NOT NULL,
  "created_by" INTEGER,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "cemetery_map_frame_plots_pkey" PRIMARY KEY ("frame_id", "physical_plot_id"),
  CONSTRAINT "cemetery_map_frame_plots_frame_id_fkey" FOREIGN KEY ("frame_id")
    REFERENCES "cemetery_map_frames"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "cemetery_map_frame_plots_physical_plot_id_fkey" FOREIGN KEY ("physical_plot_id")
    REFERENCES "physical_plots"("physical_plot_id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "cemetery_map_frame_plots_physical_plot_id_idx"
  ON "cemetery_map_frame_plots"("physical_plot_id");
