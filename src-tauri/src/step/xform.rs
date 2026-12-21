//! Minimal 3D affine transform used for assembly placement.

pub type Vec3 = [f64; 3];

/// Affine transform stored as the top three rows of a 4x4 matrix
/// (the bottom row is implicitly `0 0 0 1`).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Xform {
    pub m: [[f64; 4]; 3],
}

impl Default for Xform {
    fn default() -> Self {
        Self::IDENTITY
    }
}

impl Xform {
    pub const IDENTITY: Xform = Xform {
        m: [
            [1.0, 0.0, 0.0, 0.0],
            [0.0, 1.0, 0.0, 0.0],
            [0.0, 0.0, 1.0, 0.0],
        ],
    };

    /// Builds a transform whose columns are the given axes and origin.
    pub fn from_axes(x: Vec3, y: Vec3, z: Vec3, o: Vec3) -> Self {
        Xform {
            m: [
                [x[0], y[0], z[0], o[0]],
                [x[1], y[1], z[1], o[1]],
                [x[2], y[2], z[2], o[2]],
            ],
        }
    }

    /// Right-handed orthonormal frame from an origin, a main (Z) axis and a
    /// reference (X) direction, as in STEP's `axis2_placement_3d`.
    pub fn frame(origin: Vec3, axis: Option<Vec3>, ref_dir: Option<Vec3>) -> Self {
        let z = axis.and_then(normalize).unwrap_or([0.0, 0.0, 1.0]);
        let mut xr = ref_dir.unwrap_or([1.0, 0.0, 0.0]);
        // Project the reference direction onto the plane normal to Z.
        let d = dot(xr, z);
        xr = sub(xr, scale(z, d));
        let x = normalize(xr).unwrap_or_else(|| any_perpendicular(z));
        let y = cross(z, x);
        Xform::from_axes(x, y, z, origin)
    }

    /// `self * other`: apply `other` first, then `self`.
    pub fn mul(&self, o: &Xform) -> Xform {
        let a = &self.m;
        let b = &o.m;
        let mut r = [[0.0; 4]; 3];
        for (i, row) in r.iter_mut().enumerate() {
            for (j, cell) in row.iter_mut().enumerate() {
                let mut s = a[i][0] * b[0][j] + a[i][1] * b[1][j] + a[i][2] * b[2][j];
                if j == 3 {
                    s += a[i][3];
                }
                *cell = s;
            }
        }
        Xform { m: r }
    }

    /// General affine inverse (handles scale as well as rigid motion).
    pub fn inverse(&self) -> Xform {
        let m = &self.m;
        let (a, b, c) = (m[0][0], m[0][1], m[0][2]);
        let (d, e, f) = (m[1][0], m[1][1], m[1][2]);
        let (g, h, i) = (m[2][0], m[2][1], m[2][2]);
        let co00 = e * i - f * h;
        let co01 = -(d * i - f * g);
        let co02 = d * h - e * g;
        let det = a * co00 + b * co01 + c * co02;
        if det.abs() < 1e-300 {
            return Xform::IDENTITY;
        }
        let inv_det = 1.0 / det;
        let r = [
            [co00, -(b * i - c * h), b * f - c * e],
            [co01, a * i - c * g, -(a * f - c * d)],
            [co02, -(a * h - b * g), a * e - b * d],
        ];
        let mut out = [[0.0; 4]; 3];
        for row in 0..3 {
            for col in 0..3 {
                out[row][col] = r[row][col] * inv_det;
            }
        }
        let t = [m[0][3], m[1][3], m[2][3]];
        for out_row in out.iter_mut() {
            out_row[3] = -(out_row[0] * t[0] + out_row[1] * t[1] + out_row[2] * t[2]);
        }
        Xform { m: out }
    }

    pub fn apply(&self, p: Vec3) -> Vec3 {
        let m = &self.m;
        [
            m[0][0] * p[0] + m[0][1] * p[1] + m[0][2] * p[2] + m[0][3],
            m[1][0] * p[0] + m[1][1] * p[1] + m[1][2] * p[2] + m[1][3],
            m[2][0] * p[0] + m[2][1] * p[1] + m[2][2] * p[2] + m[2][3],
        ]
    }

    /// Column-major 4x4, as expected by three.js `Matrix4.fromArray`.
    pub fn to_column_major(&self) -> [f64; 16] {
        let m = &self.m;
        [
            m[0][0], m[1][0], m[2][0], 0.0, //
            m[0][1], m[1][1], m[2][1], 0.0, //
            m[0][2], m[1][2], m[2][2], 0.0, //
            m[0][3], m[1][3], m[2][3], 1.0,
        ]
    }
}

pub fn dot(a: Vec3, b: Vec3) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

pub fn cross(a: Vec3, b: Vec3) -> Vec3 {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}

pub fn sub(a: Vec3, b: Vec3) -> Vec3 {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

pub fn scale(a: Vec3, s: f64) -> Vec3 {
    [a[0] * s, a[1] * s, a[2] * s]
}

pub fn normalize(a: Vec3) -> Option<Vec3> {
    let l = dot(a, a).sqrt();
    (l > 1e-12 && l.is_finite()).then(|| scale(a, 1.0 / l))
}

fn any_perpendicular(z: Vec3) -> Vec3 {
    let helper = if z[0].abs() < 0.9 { [1.0, 0.0, 0.0] } else { [0.0, 1.0, 0.0] };
    normalize(cross(helper, z)).unwrap_or([1.0, 0.0, 0.0])
}

#[cfg(test)]
mod tests {
    use super::*;

    fn close(a: &Xform, b: &Xform) -> bool {
        a.m.iter()
            .flatten()
            .zip(b.m.iter().flatten())
            .all(|(x, y)| (x - y).abs() < 1e-9)
    }

    #[test]
    fn inverse_roundtrip() {
        let t = Xform::frame([1.0, 2.0, 3.0], Some([0.0, 1.0, 1.0]), Some([1.0, 0.0, 0.0]));
        assert!(close(&t.mul(&t.inverse()), &Xform::IDENTITY));
        assert!(close(&t.inverse().mul(&t), &Xform::IDENTITY));
    }

    #[test]
    fn frame_is_right_handed() {
        let t = Xform::frame([0.0; 3], Some([0.0, 0.0, 1.0]), Some([0.0, 1.0, 0.0]));
        // X -> +Y, so Y must be -X for a right-handed frame.
        let p = t.apply([0.0, 1.0, 0.0]);
        assert!((p[0] + 1.0).abs() < 1e-12 && p[1].abs() < 1e-12);
    }
}
