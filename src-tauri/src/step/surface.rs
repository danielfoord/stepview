//! The analytic surface under a B-rep face (plane, cylinder, cone, sphere,
//! torus), for measuring radii, axes and angles in the viewer.
//!
//! The parameters are found by evaluating the surface at a few points and
//! fitting circles, not by reading truck's internal representation, so they
//! hold for any placement, and for surfaces whose `u` and `v` are swapped
//! (truck swaps them when it inverts a surface).

use std::f64::consts::PI;
use truck_stepio::r#in::alias::*;

/// What a face's surface is, in the shell's own coordinates.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum FaceGeom {
    Other,
    /// `normal` points out of the solid.
    Plane { point: Point3, normal: Vector3 },
    /// `point` is on the axis.
    Cylinder { point: Point3, axis: Vector3, radius: f64 },
    /// `axis` points from the apex towards the opening.
    Cone { apex: Point3, axis: Vector3, half_angle: f64 },
    Sphere { center: Point3, radius: f64 },
    Torus { center: Point3, axis: Vector3, major: f64, minor: f64 },
}

/// Floats per face in the payload: see [`FaceGeom::pack`].
pub const PACKED_LEN: usize = 9;
/// Kind of a packed plane.
pub const PLANE: f32 = 1.0;

impl FaceGeom {
    /// `[kind, a, b, x, y, z, dx, dy, dz]`, with kind 0 other, 1 plane,
    /// 2 cylinder, 3 cone, 4 sphere, 5 torus. `a` / `b` are the radius (or
    /// major and minor radii, or the cone's half angle); `xyz` is the plane
    /// point, axis point, apex or centre; `d` the normal or axis.
    pub fn pack(&self) -> [f32; PACKED_LEN] {
        let f = |kind: f32, a: f64, b: f64, p: Point3, d: Vector3| {
            [kind, a as f32, b as f32, p.x as f32, p.y as f32, p.z as f32, d.x as f32, d.y as f32, d.z as f32]
        };
        let zero = Vector3::new(0.0, 0.0, 0.0);
        match *self {
            FaceGeom::Other => [0.0; PACKED_LEN],
            FaceGeom::Plane { point, normal } => f(PLANE, 0.0, 0.0, point, normal),
            FaceGeom::Cylinder { point, axis, radius } => f(2.0, radius, 0.0, point, axis),
            FaceGeom::Cone { apex, axis, half_angle } => f(3.0, half_angle, 0.0, apex, axis),
            FaceGeom::Sphere { center, radius } => f(4.0, radius, 0.0, center, zero),
            FaceGeom::Torus { center, axis, major, minor } => f(5.0, major, minor, center, axis),
        }
    }

    fn is_finite(&self) -> bool {
        let p = |p: Point3| p.x.is_finite() && p.y.is_finite() && p.z.is_finite();
        let v = |v: Vector3| v.x.is_finite() && v.y.is_finite() && v.z.is_finite();
        let r = |r: f64| r.is_finite() && r > 0.0;
        match *self {
            FaceGeom::Other => true,
            FaceGeom::Plane { point, normal } => p(point) && v(normal),
            FaceGeom::Cylinder { point, axis, radius } => p(point) && v(axis) && r(radius),
            FaceGeom::Cone { apex, axis, half_angle } => p(apex) && v(axis) && r(half_angle),
            FaceGeom::Sphere { center, radius } => p(center) && r(radius),
            FaceGeom::Torus { center, axis, major, minor } => p(center) && v(axis) && r(major) && r(minor),
        }
    }
}

/// Classifies a face's surface. `orientation` is the face's sense relative to
/// its surface; it flips the plane normal so that it points out of the solid.
pub fn classify(surface: &Surface, orientation: bool) -> FaceGeom {
    let Surface::ElementarySurface(e) = surface else {
        return FaceGeom::Other;
    };
    let s = |u: f64, v: f64| surface.subs(u, v);
    let geom = match e.as_ref() {
        ElementarySurface::Plane(_) => {
            let n = surface.normal(0.0, 0.0);
            let n = if orientation { n } else { -n };
            (n.magnitude2() > 0.0).then(|| FaceGeom::Plane { point: s(0.0, 0.0), normal: n.normalize() })
        }
        ElementarySurface::CylindricalSurface(_) | ElementarySurface::ConicalSurface(_) => revolved(&s),
        ElementarySurface::Sphere(_) => sphere(&s),
        ElementarySurface::ToroidalSurface(_) => torus(&s),
    };
    geom.filter(FaceGeom::is_finite).unwrap_or(FaceGeom::Other)
}

#[derive(Clone, Copy, Debug)]
struct Circle {
    center: Point3,
    radius: f64,
    normal: Vector3,
}

/// The circle through three points, if they are not (nearly) collinear.
fn circle3(a: Point3, b: Point3, c: Point3) -> Option<Circle> {
    let ab = b - a;
    let ac = c - a;
    let n = ab.cross(ac);
    let n2 = n.magnitude2();
    let scale = ab.magnitude2().max(ac.magnitude2());
    if !(n2 > 1e-18 * scale * scale) {
        return None;
    }
    let off = (n.cross(ab) * ac.magnitude2() + ac.cross(n) * ab.magnitude2()) / (2.0 * n2);
    Some(Circle { center: a + off, radius: off.magnitude(), normal: n / n2.sqrt() })
}

const THIRDS: [f64; 3] = [0.0, 2.0 * PI / 3.0, 4.0 * PI / 3.0];

/// The circle traced by the angle parameter (`u` if `angle_is_u`, else `v`)
/// with the other parameter held at `fixed`.
fn ring(s: &impl Fn(f64, f64) -> Point3, angle_is_u: bool, fixed: f64) -> Option<Circle> {
    let p = |t: f64| if angle_is_u { s(t, fixed) } else { s(fixed, t) };
    circle3(p(THIRDS[0]), p(THIRDS[1]), p(THIRDS[2]))
}

fn close(a: f64, b: f64) -> bool {
    (a - b).abs() <= 1e-7 * a.abs().max(b.abs()).max(1e-9)
}

/// A line revolved about an axis: a cylinder, or a cone if the radius changes
/// along the line. One parameter is the angle, the other runs along the line,
/// which traces no circle.
fn revolved(s: &impl Fn(f64, f64) -> Point3) -> Option<FaceGeom> {
    let angle_is_u = ring(s, true, 0.5).is_some() && ring(s, false, 0.5).is_none();
    let a = ring(s, angle_is_u, 0.5)?;
    let b = ring(s, angle_is_u, 1.0)?;
    let d = b.center - a.center;
    let h = d.magnitude();
    if close(a.radius, b.radius) || h < 1e-12 {
        return Some(FaceGeom::Cylinder { point: a.center, axis: a.normal, radius: a.radius });
    }
    // Axis from the apex towards the opening, where the radius grows.
    let axis = if b.radius > a.radius { d / h } else { -d / h };
    let half_angle = ((b.radius - a.radius).abs() / h).atan();
    // The radius reaches zero `a.radius / tan` before `a`, against the axis.
    let apex = a.center - axis * (a.radius * h / (b.radius - a.radius).abs());
    Some(FaceGeom::Cone { apex, axis, half_angle })
}

/// The sphere through four surface points.
fn sphere(s: &impl Fn(f64, f64) -> Point3) -> Option<FaceGeom> {
    let p = [s(0.3, 0.4), s(1.1, 2.0), s(2.0, 4.0), s(-0.7, 5.5)];
    // |p_i - c|² = r² for all i gives 2 (p_i - p_0)·c = |p_i|² - |p_0|².
    let o = p[0].to_vec();
    let rows: Vec<Vector3> = p[1..].iter().map(|q| (q.to_vec() - o) * 2.0).collect();
    let rhs: Vec<f64> = p[1..].iter().map(|q| q.to_vec().magnitude2() - o.magnitude2()).collect();
    let det = rows[0].dot(rows[1].cross(rows[2]));
    let scale = rows.iter().map(|r| r.magnitude()).fold(0.0, f64::max);
    if !(det.abs() > 1e-12 * scale.powi(3)) {
        return None;
    }
    let c = (rows[1].cross(rows[2]) * rhs[0] + rows[2].cross(rows[0]) * rhs[1] + rows[0].cross(rows[1]) * rhs[2]) / det;
    let center = Point3::from_vec(c);
    Some(FaceGeom::Sphere { center, radius: (p[0] - center).magnitude() })
}

/// A torus: its minor (tube) circles keep their radius as the major angle
/// changes, while its major circles do not.
fn torus(s: &impl Fn(f64, f64) -> Point3) -> Option<FaceGeom> {
    let (f0, f1) = (0.4, 1.3);
    let minor_is_u = match (ring(s, true, f0), ring(s, true, f1)) {
        (Some(a), Some(b)) if close(a.radius, b.radius) => true,
        _ => false,
    };
    let minor = ring(s, minor_is_u, f0)?.radius;
    // Tube centres at three major angles lie on the major circle.
    let centre = |t: f64| ring(s, minor_is_u, t).map(|c| c.center);
    let major = circle3(centre(THIRDS[0])?, centre(THIRDS[1])?, centre(THIRDS[2])?)?;
    Some(FaceGeom::Torus { center: major.center, axis: major.normal, major: major.radius, minor })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn placement() -> Matrix4 {
        // An arbitrary rigid placement, so nothing relies on the default axes.
        Matrix4::from_translation(Vector3::new(10.0, -4.0, 7.0))
            * Matrix4::from_axis_angle(Vector3::new(1.0, 2.0, 3.0).normalize(), Rad(0.7))
    }

    fn place(p: Point3) -> Point3 {
        placement().transform_point(p)
    }

    fn place_dir(v: Vector3) -> Vector3 {
        placement().transform_vector(v)
    }

    fn elementary(e: ElementarySurface) -> Surface {
        Surface::ElementarySurface(Box::new(e))
    }

    fn near(a: f64, b: f64) -> bool {
        (a - b).abs() < 1e-9 * a.abs().max(1.0)
    }

    fn parallel(a: Vector3, b: Vector3) -> bool {
        a.normalize().cross(b.normalize()).magnitude() < 1e-9
    }

    /// Distance from `p` to the line through `o` along `d`.
    fn off_line(p: Point3, o: Point3, d: Vector3) -> f64 {
        (p - o).cross(d.normalize()).magnitude()
    }

    /// As truck-stepio builds a STEP `cylindrical_surface` (inverted, so its
    /// parameters are swapped), then placed.
    fn cylinder(radius: f64) -> Surface {
        let p = Point3::new(radius, 0.0, 0.0);
        let z = Vector3::unit_z();
        let mut c = Processor::new(RevolutedCurve::by_revolution(Line(p, p + z), Point3::origin(), z));
        c.invert();
        elementary(ElementarySurface::CylindricalSurface(c.transformed(placement())))
    }

    #[test]
    fn circle_through_three_points() {
        let c = circle3(Point3::new(1.0, 0.0, 2.0), Point3::new(-1.0, 0.0, 2.0), Point3::new(0.0, 1.0, 2.0)).unwrap();
        assert!(near(c.radius, 1.0) && (c.center - Point3::new(0.0, 0.0, 2.0)).magnitude() < 1e-12);
        assert!(parallel(c.normal, Vector3::unit_z()));
        assert!(circle3(Point3::origin(), Point3::new(1.0, 1.0, 1.0), Point3::new(2.0, 2.0, 2.0)).is_none());
    }

    #[test]
    fn cylinder_radius_and_axis() {
        let FaceGeom::Cylinder { point, axis, radius } = classify(&cylinder(6.5), true) else {
            panic!("not a cylinder");
        };
        assert!(near(radius, 6.5), "radius {radius}");
        assert!(parallel(axis, place_dir(Vector3::unit_z())));
        assert!(off_line(point, place(Point3::origin()), place_dir(Vector3::unit_z())) < 1e-9);
    }

    #[test]
    fn cone_apex_axis_and_half_angle() {
        // As truck-stepio builds a STEP `conical_surface`: radius 4 at the
        // placement, 30° half angle, so the apex is 4 / tan 30° below it.
        let half = 30f64.to_radians();
        let p = Point3::new(4.0, 0.0, 0.0);
        let rev = RevolutedCurve::by_revolution(
            Line(p, p + Vector3::new(half.tan(), 0.0, 1.0)),
            Point3::origin(),
            Vector3::unit_z(),
        );
        let mut c = Processor::new(rev);
        c.transform_by(placement());
        c.invert();
        let FaceGeom::Cone { apex, axis, half_angle } = classify(&elementary(ElementarySurface::ConicalSurface(c)), true)
        else {
            panic!("not a cone");
        };
        assert!(near(half_angle, half), "half angle {half_angle}");
        let expected = place(Point3::new(0.0, 0.0, -4.0 / half.tan()));
        assert!((apex - expected).magnitude() < 1e-9, "apex {apex:?}");
        assert!((axis - place_dir(Vector3::unit_z())).magnitude() < 1e-9, "axis {axis:?}");
    }

    #[test]
    fn sphere_centre_and_radius() {
        let s = Processor::new(Sphere(re_exports::Sphere::new(Point3::new(1.0, 2.0, 3.0), 2.5)))
            .transformed(placement());
        let FaceGeom::Sphere { center, radius } = classify(&elementary(ElementarySurface::Sphere(s)), true) else {
            panic!("not a sphere");
        };
        assert!(near(radius, 2.5), "radius {radius}");
        assert!((center - place(Point3::new(1.0, 2.0, 3.0))).magnitude() < 1e-9);
    }

    #[test]
    fn torus_major_and_minor_radius() {
        let t = Processor::new(Torus::new(Point3::origin(), 10.0, 1.5)).transformed(placement());
        let FaceGeom::Torus { center, axis, major, minor } =
            classify(&elementary(ElementarySurface::ToroidalSurface(t.clone())), true)
        else {
            panic!("not a torus");
        };
        assert!(near(major, 10.0) && near(minor, 1.5), "{major} / {minor}");
        assert!((center - place(Point3::origin())).magnitude() < 1e-9);
        assert!(parallel(axis, place_dir(Vector3::unit_z())));
        // Same answer with the parameters swapped, as for an inverted face.
        let mut inv = t;
        inv.invert();
        let swapped = classify(&elementary(ElementarySurface::ToroidalSurface(inv)), true);
        assert!(matches!(swapped, FaceGeom::Torus { major, minor, .. } if near(major, 10.0) && near(minor, 1.5)));
    }

    #[test]
    fn plane_normal_follows_face_orientation() {
        let plane = Plane::new(
            place(Point3::new(0.0, 0.0, 5.0)),
            place(Point3::new(1.0, 0.0, 5.0)),
            place(Point3::new(0.0, 1.0, 5.0)),
        );
        let s = elementary(ElementarySurface::Plane(plane));
        let (FaceGeom::Plane { point, normal: up }, FaceGeom::Plane { normal: down, .. }) =
            (classify(&s, true), classify(&s, false))
        else {
            panic!("not a plane");
        };
        let z = place_dir(Vector3::unit_z());
        assert!((up - z).magnitude() < 1e-9 && (down + z).magnitude() < 1e-9);
        assert!((point - place(Point3::new(0.0, 0.0, 5.0))).dot(z).abs() < 1e-9);
    }

    #[test]
    fn free_form_surfaces_are_other() {
        let knots = KnotVec::bezier_knot(1);
        let pts = vec![
            vec![Point3::new(0.0, 0.0, 0.0), Point3::new(0.0, 1.0, 0.0)],
            vec![Point3::new(1.0, 0.0, 0.0), Point3::new(1.0, 1.0, 1.0)],
        ];
        let s = Surface::BSplineSurface(Box::new(BSplineSurface::new((knots.clone(), knots), pts)));
        assert_eq!(classify(&s, true), FaceGeom::Other);
    }

    #[test]
    fn packs_kind_and_parameters() {
        let packed = classify(&cylinder(3.0), true).pack();
        assert_eq!(packed[0], 2.0);
        assert!((packed[1] - 3.0).abs() < 1e-5);
        assert_eq!(FaceGeom::Other.pack(), [0.0; PACKED_LEN]);
    }
}
