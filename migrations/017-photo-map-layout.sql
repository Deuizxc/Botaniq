-- Reset top-level plots 1..27 to use the updated campus layout defaults while preserving greenhouse interior beds.
UPDATE plots
SET map_x = NULL, map_y = NULL, map_w = NULL, map_h = NULL
WHERE parent_plot_id IS NULL AND map_slot BETWEEN 1 AND 27;
